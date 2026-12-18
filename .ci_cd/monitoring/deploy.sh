#!/bin/bash
# Operate one independent Alloy Compose project on the local Linux host.
set -euo pipefail
umask 077
export LC_ALL=C

fail() {
    printf 'FAIL %s\n' "$1" >&2
    exit 1
}

# Keep command output private. In particular, AWS and validation errors can
# include password values. Inherit only the operator's PATH and HOME.
run() {
    local seconds=$1
    shift
    env -i PATH="$PATH" HOME="$HOME" DOCKER_HOST=unix:///var/run/docker.sock \
        AWS_CONFIG_FILE=/dev/null AWS_SHARED_CREDENTIALS_FILE=/dev/null \
        AWS_EC2_METADATA_DISABLED=false AWS_PAGER= AWS_MAX_ATTEMPTS=2 AWS_RETRY_MODE=standard \
        timeout -k 5 "$seconds" "$@" 2>/dev/null
}

docker_cmd() {
    run 30 docker "$@" || fail "Docker $1 failed or timed out. Inspect host state before retrying"
}

check_mount() {
    local mounted boot
    mounted=$(run 30 findmnt --json -M "$data" -o TARGET,FSTYPE,UUID,OPTIONS) || fail "Missing data mount"
    jq -e --arg target "$data" --arg uuid "$data_uuid" '
        .filesystems[0] | .target == $target and .fstype == "xfs" and .uuid == $uuid
        and (.options | split(",") | index("rw") != null)
    ' <<< "$mounted" >/dev/null || fail "Expected writable XFS data filesystem is not mounted"
    boot=$(run 30 findmnt -rn -M / -o UUID) || fail "Cannot identify boot filesystem"
    [[ -n $boot && $boot != "$data_uuid" ]] || fail "Docker state must be separate from the boot filesystem"
    [[ $(docker_cmd info --format '{{.DockerRootDir}}') == /var/lib/docker ]] || fail "Unexpected Docker root"
}

# A missing container is valid. An ambiguous project or foreign owner is not.
inspect_collector() {
    local ids
    ids=$(docker_cmd ps -aq --filter "label=com.docker.compose.project=$project")
    record=null
    pid=0
    if [[ -n $ids ]]; then
        [[ $ids != *$'\n'* ]] || fail "Multiple project containers"
        record=$(docker_cmd inspect "$ids" | jq -ce --arg project "$project" --arg root "$root" '
            select(length == 1) | .[0] | select(.Config.Labels |
                .["org.openremote.monitoring.project"] == $project and
                .["org.openremote.monitoring.root"] == $root and
                .["com.docker.compose.service"] == "alloy")') ||
            fail "Unmanaged project container; perform the agreed manual cutover first"
        pid=$(jq -er 'if .State.Running then .State.Pid else 0 end' <<< "$record")
    fi
}

inspect_volume() {
    local names
    names=$(docker_cmd volume ls --format '{{.Name}}')
    volume_exists=false
    if grep -Fxq -- "$volume" <<< "$names"; then
        docker_cmd volume inspect "$volume" | jq -e --arg project "$project" --arg path "$data/$volume/_data" '
            .[0] | .Labels["org.openremote.monitoring.project"] == $project and
            .Driver == "local" and ((.Options // {}) | length == 0) and .Mountpoint == $path
        ' >/dev/null || fail "State volume ownership mismatch or unexpected storage"
        volume_exists=true
    fi
}

# Query both TCP families. Require a positive owner match for every socket,
# including wildcard binds. Missing process information fails closed.
inspect_port() {
    local line
    sockets=$(run 10 ss -H -ltnp "sport = :$1") || fail "Cannot inspect listeners"
    while IFS= read -r line; do
        [[ -z $line ]] && continue
        [[ $pid != 0 && $line == *"pid=$pid,"* ]] || return 1
    done <<< "$sockets"
}

healthy() {
    local path code
    [[ $pid != 0 ]] || return 1
    inspect_port "$http_port" || return 1
    [[ -n $sockets ]] || return 1
    for path in ready healthy; do
        code=$(run 5 curl -q --noproxy '*' -s --max-time 3 -o /dev/null -w '%{http_code}' \
            "http://127.0.0.1:$http_port/-/$path") || return 1
        [[ $code == 200 ]] || return 1
    done
}

render() {
    local directory=$1 file
    compose=("${compose_bin[@]}" --project-directory "$directory" --env-file "$directory/customer.env"
             -p "$project" -f "$directory/compose.yaml")
    for file in compose.traces.yaml image.override.yaml runtime.override.yaml; do
        if [[ -f $directory/$file ]]; then
            compose+=(-f "$directory/$file")
        fi
    done
    model=$(run 30 "${compose[@]}" config --format json) || fail "Compose configuration failed"
}

check_settings() {
    local address host port key assigned
    jq -e --arg project "$project" '
        (.services | keys == ["alloy"]) and .volumes["alloy-data"].external == true and
        (.services.alloy | .network_mode == "host" and
            (.environment |
                (.SOURCE_COMPOSE_PROJECT as $pattern | $project | test("^(" + $pattern + ")$") | not) and
                all([.LOKI_URL, .METRICS_URL, (.TEMPO_OTLP_ENDPOINT // empty)][];
                    test("^https://[^/@?#[:space:]]+([/?#]|$)"))))
    ' <<< "$model" >/dev/null 2>&1 || fail "Invalid Alloy service, log selection, HTTPS endpoint or external state"
    volume=$(jq -er '.volumes["alloy-data"].name | select(test("^[a-zA-Z0-9][a-zA-Z0-9_.-]+$"))' <<< "$model") ||
        fail "Invalid stable volume name"
    image=$(jq -er '.services.alloy.image' <<< "$model")
    address=$(jq -er '[.services.alloy.command[] | select(startswith("--server.http.listen-addr="))]
        | select(length == 1) | .[0]' <<< "$model") || fail "Expected one management address"
    [[ $address =~ ^--server\.http\.listen-addr=127\.0\.0\.1:([0-9]+)$ ]] || fail "Management must listen on loopback"
    http_port=${BASH_REMATCH[1]}
    ports=("$http_port")
    for key in OTLP_GRPC_LISTEN_ADDRESS OTLP_HTTP_LISTEN_ADDRESS; do
        address=$(jq -r --arg key "$key" '.services.alloy.environment[$key] // empty' <<< "$model")
        [[ -n $address ]] || continue
        host=${address%:*}
        host=${host#\[}
        host=${host%\]}
        [[ $address == *:* && $host =~ ^[0-9a-fA-F:.]+$ &&
            ( $host == *:* || $host =~ ^[0-9]+(\.[0-9]+){3}$ ) ]] || fail "Invalid OTLP address"
        # Let ip normalize IPv6 and restrict results to this exact host address.
        assigned=$(run 30 ip -j address show to "$host" | jq -er '
            [.[].addr_info[]?.local] | first | select(type == "string")') ||
            fail "OTLP address is not assigned to this host"
        [[ $assigned =~ ^(10\.|127\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.|f[cd][0-9a-f]{2}:|::1$) ]] ||
            fail "OTLP requires a loopback or private host IP"
        ports+=("${address##*:}")
    done
    local seen=" "
    for port in "${ports[@]}"; do
        [[ $port =~ ^[1-9][0-9]{3,4}$ && $port -ge 1024 && $port -le 65535 && $seen != *" $port "* ]] ||
            fail "Invalid or duplicate listener ports"
        seen+="$port "
        inspect_port "$port" || fail "Port $port belongs to another process"
    done
}

read_secret() {
    local account region key
    account=$(jq -er '.services.alloy.environment.ALLOY_AWS_ACCOUNT_ID' <<< "$model")
    [[ $secret_arn =~ ^arn:aws:secretsmanager:([a-z0-9-]+):([0-9]{12}):secret:.+$ && ${BASH_REMATCH[2]} == "$account" ]] ||
        fail "Secret ARN must match the configured AWS account"
    region=${BASH_REMATCH[1]}
    local aws=(aws --region "$region" --output json --cli-connect-timeout 5 --cli-read-timeout 15)
    run 30 "${aws[@]}" sts get-caller-identity | jq -e --arg account "$account" '
        .Account == $account and (.Arn | contains(":assumed-role/"))' >/dev/null ||
        fail "Expected same-account instance credentials"
    # Stream to private files. Never hold a password in a shell variable.
    run 60 "${aws[@]}" secretsmanager get-secret-value --secret-id "$secret_arn" --version-stage AWSCURRENT |
        jq -se --arg arn "$secret_arn" '
            select(length == 1) | .[0]
            | select(.ARN == $arn and (.VersionStages | type == "array" and index("AWSCURRENT") != null))
            | .SecretString | fromjson | select(type == "object")
            | select(all([.loki_password, .metrics_password][]; type == "string" and test("\\S")))
        ' > "$work/secret.json" 2>/dev/null || fail "Cannot retrieve or validate monitoring passwords"
    mkdir "$candidate/credentials"
    for key in loki_password metrics_password; do
        jq -ej --arg key "$key" '.[$key]' "$work/secret.json" > "$candidate/credentials/$key" 2>/dev/null ||
            fail "Cannot write monitoring passwords"
    done
    rm "$work/secret.json"
}

pin_image() {
    local digests
    if [[ $image =~ ^grafana/alloy@sha256:[0-9a-f]{64}$ ]]; then
        if run 30 docker image inspect "$image" | jq -e --arg image "$image" \
            '.[0].RepoDigests | index($image) != null' >/dev/null; then
            return
        fi
    elif [[ $image == grafana/alloy:latest || ! $image =~ ^grafana/alloy:[A-Za-z0-9_.-]+$ ]]; then
        fail "Select an explicit Alloy version or resolved digest"
    fi
    run 180 docker pull "$image" >/dev/null || fail "Image pull failed or timed out"
    digests=$(docker_cmd image inspect "$image" | jq -er '
        [.[0].RepoDigests[] | select(test("^grafana/alloy@sha256:[0-9a-f]{64}$"))]
        | select(length == 1) | .[0]') || fail "Cannot resolve an unambiguous Alloy image digest"
    [[ $image != *@* || $image == "$digests" ]] || fail "Unexpected image digest"
    image=$digests
}

validate_alloy() {
    local args key argument
    # NUL delimiters keep each rendered value in exactly one Docker argument.
    jq -j '.services.alloy |
        (.environment | to_entries[] | "--env\u0000", .key, "=", .value, "\u0000"),
        (.volumes[] | select(.target | startswith("/etc/alloy/config/")) |
            "--mount\u0000type=bind,src=", .source, ",dst=", .target, ",readonly\u0000")
    ' <<< "$model" > "$work/arguments"
    args=()
    while IFS= read -r -d '' argument; do
        args+=("$argument")
    done < "$work/arguments"
    for key in loki_password metrics_password; do
        args+=(--mount "type=bind,src=$release/credentials/$key,dst=/run/secrets/$key,readonly")
    done
    run 90 "${helper[@]}" --security-opt no-new-privileges=true --memory 512m --cpus 0.5 \
        "${args[@]}" "$image" validate /etc/alloy/config >/dev/null || fail "Alloy validation failed"
}

state_access() {
    local args=(--memory 64m --entrypoint /bin/sh)
    # shellcheck disable=SC2016 # Expanded by the container shell.
    local test_write='f=$(mktemp /var/lib/alloy/data/.write-check.XXXXXX); rm -- "$f"'
    if [[ $1 == initialize ]]; then
        args+=(--cap-add CHOWN --cap-add FOWNER)
        test_write='chmod 0770 /var/lib/alloy/data; chown 473:473 /var/lib/alloy/data; '"$test_write"
    fi
    run 30 "${helper[@]}" "${args[@]}" --mount "type=volume,src=$volume,dst=/var/lib/alloy/data" \
        "$image" -ec "$test_write" >/dev/null || fail "Cannot access Alloy state"
}

resolve_release() {
    local target
    target=$(realpath -e -- "$1") || fail "Missing release"
    [[ -d $target && ${target%/*} == "$root/releases" ]] || fail "Release is outside this installation"
    printf '%s\n' "$target"
}

pointer() {
    if [[ -L $root/$1 ]]; then
        resolve_release "$root/$1"
    elif [[ -e $root/$1 ]]; then
        fail "$1 must be a release symlink"
    fi
}

publish() {
    local name target
    [[ $current != "$release" ]] || return 0
    for name in previous current; do
        if [[ $name == previous ]]; then
            target=$current
        else
            target=$release
        fi
        [[ -n $target ]] || continue
        ln -sfnT "releases/${target##*/}" "$root/$name.new"
        mv -Tf "$root/$name.new" "$root/$name"
    done
}

same_release() {
    local file
    [[ -n $current ]] || return 1
    if [[ $traces == false && -e $current/compose.traces.yaml ]]; then
        return 1
    fi
    for file in "$@" customer.env credentials/{loki,metrics}_password; do
        cmp -s "$candidate/$file" "$current/$file" || return 1
    done
    jq -e --arg image "$image" '. == {services:{alloy:{image:$image}}}' \
        "$current/image.override.yaml" >/dev/null 2>&1
}

prepare_release() {
    local file old_volume=""
    local files=(compose.yaml config/logs.alloy config/host-metrics.alloy)
    if [[ $traces == true ]]; then
        files+=(compose.traces.yaml config/traces.alloy)
    fi
    mkdir -p "$candidate/config"
    for file in "${files[@]}"; do
        install -m 600 "$source_dir/$file" "$candidate/$file"
    done
    install -m 600 "$env_file" "$candidate/customer.env"
    if [[ -f $source_dir/image.override.yaml ]]; then
        install -m 600 "$source_dir/image.override.yaml" "$candidate/image.override.yaml"
    fi
    if [[ -n $current ]]; then
        render "$current"
        old_volume=$(jq -er '.volumes["alloy-data"].name' <<< "$model")
    fi
    render "$candidate"
    check_settings
    inspect_volume
    if [[ $volume_exists == false ]]; then
        [[ $create_state == true && $record == null && -z $current ]] ||
            fail "Expected state volume is missing; --create-state is only for a fresh installation"
    fi
    [[ -z $current || $old_volume == "$volume" ]] || fail "Changing retained state requires operator review"
    check_running_volume
    if [[ $action == plan ]]; then
        local root_free data_free
        root_free=$(run 30 df -B1 --output=avail / | tail -1)
        data_free=$(run 30 df -B1 --output=avail "$data" | tail -1)
        jq -n --arg project "$project" --arg volume "$volume" --arg image "$image" \
            --argjson traces "$traces" --argjson exists "$volume_exists" --argjson root_free "$root_free" \
            --argjson data_free "$data_free" --arg container "$(jq -r '.State.Status // "missing"' <<< "$record")" \
            '{project:$project, container:$container, state_volume:$volume, create_state:($exists|not),
              image:$image, traces:$traces, root_free_bytes:$root_free, data_free_bytes:$data_free,
              next:"Deploy will resolve image and compare configuration/passwords before applying Compose"}'
        exit 0
    fi
    [[ -n $secret_arn ]] || fail "--secret-arn is required for deploy"
    read_secret
    pin_image
    if same_release "${files[@]}"; then
        release=$current
    else
        mkdir -p "$root/releases"
        release=$(mktemp -d "$root/releases/$(date -u +%Y%m%dT%H%M%SZ)-XXXXXXXX")
        jq -n --arg image "$image" '{services:{alloy:{image:$image}}}' > "$candidate/image.override.yaml"
        jq -n --arg project "$project" --arg root "$root" --arg dir "$release/credentials" '
            {services:{alloy:{labels:{"org.openremote.monitoring.project":$project,
                                     "org.openremote.monitoring.root":$root}}},
             secrets:{loki_password:{file:($dir+"/loki_password")},metrics_password:{file:($dir+"/metrics_password")}}}
        ' > "$candidate/runtime.override.yaml"
        cp -R "$candidate/." "$release/"
    fi
    printf 'Selected release: %s\n' "$release"
}

check_running_volume() {
    jq -e --arg volume "$volume" '
        . == null or ([.Mounts[] | select(.Destination == "/var/lib/alloy/data").Name] == [$volume])
    ' <<< "$record" >/dev/null || fail "Changing the running collector state volume requires operator review"
}

activate() {
    local port deadline expected_volume=${volume:-} existed=${volume_exists:-true}
    render "$release"
    check_settings
    [[ -z $expected_volume || $volume == "$expected_volume" ]] || fail "Release state volume changed"
    jq -e --arg project "$project" --arg root "$root" '
        .services.alloy.labels | .["org.openremote.monitoring.project"] == $project
        and .["org.openremote.monitoring.root"] == $root' <<< "$model" >/dev/null ||
        fail "Release ownership does not match this installation"
    [[ $image =~ ^grafana/alloy@sha256:[0-9a-f]{64}$ ]] || fail "Release requires a retained image digest"
    if [[ $action == rollback ]]; then
        pin_image
    fi
    validate_alloy
    check_mount
    inspect_collector
    check_running_volume
    for port in "${ports[@]}"; do
        inspect_port "$port" || fail "Port $port belongs to another process"
    done
    inspect_volume
    if [[ $existed == false ]]; then
        [[ $volume_exists == false && $record == null ]] || fail "State appeared during preparation"
        docker_cmd volume create --label "org.openremote.monitoring.project=$project" "$volume" >/dev/null
        inspect_volume
        [[ $volume_exists == true ]] || fail "Cannot verify new state"
        state_access initialize
    fi
    [[ $volume_exists == true ]] || fail "Expected state volume is missing"
    state_access check
    run 120 "${compose[@]}" up -d --no-deps --no-build --pull never alloy >/dev/null ||
        fail "Compose failed or timed out. Inspect $release before retrying"
    deadline=$((SECONDS + 90))
    while ((SECONDS < deadline)); do
        inspect_collector
        if healthy; then
            publish
            echo "PASS collector ready and components healthy; central delivery still requires verification"
            return
        fi
        sleep 2
    done
    fail "Collector did not become healthy. Retained attempted release: $release. Inspect logs and explicitly roll back if needed"
}

status() {
    local health=not_ready
    http_port=$(jq -r 'first(.Config.Cmd[]? | select(startswith("--server.http.listen-addr=127.0.0.1:"))
        | split(":") | last) // empty' <<< "$record")
    if [[ $http_port =~ ^[0-9]+$ ]] && healthy; then
        health=healthy
    fi
    jq --arg current "$current" --arg previous "$previous" --arg health "$health" '
        {current:($current | if . == "" then null else . end),
         previous:($previous | if . == "" then null else . end),
         local_health:$health, central_delivery:"not_checked", container:.Id,
         state:(.State.Status // "missing"), image:.Image}' <<< "$record"
}

[[ $EUID == 0 && $OSTYPE == linux* ]] || fail "Run as root on the Linux Docker host"
data=/var/lib/docker/volumes
helper=(docker run --rm --pull never --network none --read-only --user 0:0 --group-add 473
        --cap-drop ALL --security-opt label=disable)
action=${1:-}
case $action in
    plan|deploy|status|rollback) shift ;;
    *) fail "Usage: deploy.sh plan|deploy|status|rollback --project NAME [options]" ;;
esac
base=/opt/openremote/monitoring
source_dir=$(dirname "$(realpath -e "$0")")
project='' data_uuid='' env_file='' secret_arn='' release=''
traces=false create_state=false
while (($#)); do
    case $1 in
        --traces) traces=true; shift; continue ;;
        --create-state) create_state=true; shift; continue ;;
    esac
    (($# >= 2)) || fail "Missing option value"
    case $1 in
        --project) project=$2 ;;
        --root) base=$2 ;;
        --source) source_dir=$2 ;;
        --env-file) env_file=$2 ;;
        --data-uuid) data_uuid=$2 ;;
        --secret-arn) secret_arn=$2 ;;
        --release) release=$2 ;;
        *) fail "Unknown option" ;;
    esac
    shift 2
done
[[ $project =~ ^[a-z0-9][a-z0-9_-]{1,62}$ ]] || fail "Invalid independent Compose project name"
[[ $base == /* ]] || fail "Installation root must be absolute"
root=$(realpath -m "$base")/$project
if [[ $action == deploy || $action == rollback ]]; then
    for tool in curl cmp jq timeout ss flock grep; do
        command -v "$tool" >/dev/null || fail "Missing required tool: $tool"
    done
    mkdir -p "$root"
    [[ ! -L $root && ! -L $root/releases && ! -L $root/deploy.lock &&
        $(stat -c '%u:%a' "$root") =~ ^0:[0-7]00$ ]] || fail "Installation directory must be root-owned and private"
    exec 9>>"$root/deploy.lock"
    flock -n 9 || fail "Another monitoring operation holds the deployment lock"
fi
current=$(pointer current)
previous=$(pointer previous)
if [[ $action == status ]]; then
    inspect_collector
    status
    exit 0
fi
[[ -n $data_uuid ]] || fail "--data-uuid is required"
check_mount
inspect_collector
if run 30 docker compose version >/dev/null; then
    compose_bin=(docker compose)
else
    run 30 docker-compose version >/dev/null || fail "Compose unavailable"
    compose_bin=(docker-compose)
fi
work=$(mktemp -d /tmp/alloy-plan-XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
trap 'exit 1' HUP INT TERM
candidate=$work/candidate
if [[ $action == rollback ]]; then
    [[ -n $release || -n $previous ]] || fail "Select a retained release from this installation"
    release=$(resolve_release "${release:-$previous}")
else
    [[ -n $env_file ]] || fail "--env-file is required"
    prepare_release
fi
activate
