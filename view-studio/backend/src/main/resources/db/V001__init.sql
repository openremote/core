-- View Studio schema contract, version 1 (baseline).
-- The migration engine creates the schema and the schema_migrations table itself; this file holds the tables only.
-- Every statement is schema qualified. Nothing outside view_studio is touched.

CREATE TABLE view_studio.widgets (
    id                      UUID PRIMARY KEY,
    realm                   VARCHAR(255) NOT NULL,
    name                    VARCHAR(63)  NOT NULL,
    display_name            VARCHAR(120) NOT NULL,
    category                VARCHAR(60)  NOT NULL DEFAULT 'General',
    icon                    VARCHAR(60),
    is_builtin              BOOLEAN      NOT NULL DEFAULT FALSE,
    is_container            BOOLEAN      NOT NULL DEFAULT FALSE,
    version                 INT          NOT NULL DEFAULT 0,
    status                  VARCHAR(16)  NOT NULL DEFAULT 'DRAFT',
    draft_code              TEXT,
    draft_css               TEXT,
    draft_manifest_json     JSONB,
    published_code          TEXT,
    published_css           TEXT,
    published_manifest_json JSONB,
    dependencies_json       JSONB        NOT NULL DEFAULT '[]'::jsonb,
    published_at            TIMESTAMPTZ,
    published_by            VARCHAR(255),
    revision                INT          NOT NULL DEFAULT 1,
    created_at              TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ  NOT NULL DEFAULT now(),
    created_by              VARCHAR(255),
    updated_by              VARCHAR(255),
    manifest_json           JSONB,
    CONSTRAINT widgets_realm_name_uq UNIQUE (realm, name),
    CONSTRAINT widgets_status_ck CHECK (status IN ('DRAFT', 'PUBLISHED', 'DEPRECATED'))
);

CREATE TABLE view_studio.widget_libraries (
    id           UUID PRIMARY KEY,
    realm        VARCHAR(255) NOT NULL,
    package_name VARCHAR(214) NOT NULL,
    version      VARCHAR(64)  NOT NULL,
    format       VARCHAR(8)   NOT NULL,
    entry_file   VARCHAR(255) NOT NULL,
    content_type VARCHAR(127) NOT NULL,
    sha256       CHAR(64)     NOT NULL,
    size_bytes   BIGINT       NOT NULL,
    content      BYTEA        NOT NULL,
    revision     INT          NOT NULL DEFAULT 1,
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
    created_by   VARCHAR(255),
    updated_by   VARCHAR(255),
    CONSTRAINT widget_libraries_realm_pkg_ver_uq UNIQUE (realm, package_name, version),
    CONSTRAINT widget_libraries_format_ck CHECK (format IN ('ESM', 'CSS', 'UMD'))
);

CREATE TABLE view_studio.views (
    id                    UUID PRIMARY KEY,
    realm                 VARCHAR(255) NOT NULL,
    name                  VARCHAR(63)  NOT NULL,
    display_name          VARCHAR(120) NOT NULL,
    description           VARCHAR(2000),
    view_type             VARCHAR(8)   NOT NULL DEFAULT 'PAGE',
    layout_view_id        UUID REFERENCES view_studio.views (id) ON DELETE SET NULL,
    use_layout_theme      BOOLEAN      NOT NULL DEFAULT TRUE,
    theme_id              UUID,
    localization_table_id UUID,
    parameters_json       JSONB        NOT NULL DEFAULT '{}'::jsonb,
    content_json          JSONB,
    preview_png           BYTEA,
    version               INT          NOT NULL DEFAULT 0,
    status                VARCHAR(16)  NOT NULL DEFAULT 'DRAFT',
    published_at          TIMESTAMPTZ,
    published_by          VARCHAR(255),
    revision              INT          NOT NULL DEFAULT 1,
    created_at            TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ  NOT NULL DEFAULT now(),
    created_by            VARCHAR(255),
    updated_by            VARCHAR(255),
    CONSTRAINT views_realm_name_uq UNIQUE (realm, name),
    CONSTRAINT views_type_ck CHECK (view_type IN ('PAGE', 'LAYOUT', 'DIALOG')),
    CONSTRAINT views_status_ck CHECK (status IN ('DRAFT', 'PUBLISHED'))
);
CREATE INDEX views_layout_idx ON view_studio.views (layout_view_id);

-- Phase 3. allowed_roles on the menu is the default for items that declare none.
CREATE TABLE view_studio.menus (
    id            UUID PRIMARY KEY,
    realm         VARCHAR(255) NOT NULL,
    name          VARCHAR(63)  NOT NULL,
    label         VARCHAR(120),
    icon          VARCHAR(60),
    allowed_roles JSONB        NOT NULL DEFAULT '[]'::jsonb,
    items_json    JSONB        NOT NULL DEFAULT '[]'::jsonb,
    revision      INT          NOT NULL DEFAULT 1,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
    created_by    VARCHAR(255),
    updated_by    VARCHAR(255),
    CONSTRAINT menus_realm_name_uq UNIQUE (realm, name)
);

-- Phase 4. One row per (table name, locale). The locale 'default' is the fallback of every other locale.
CREATE TABLE view_studio.localization_tables (
    id          UUID PRIMARY KEY,
    realm       VARCHAR(255) NOT NULL,
    name        VARCHAR(63)  NOT NULL,
    locale      VARCHAR(35)  NOT NULL,
    tokens_json JSONB        NOT NULL DEFAULT '{}'::jsonb,
    revision    INT          NOT NULL DEFAULT 1,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
    created_by  VARCHAR(255),
    updated_by  VARCHAR(255),
    CONSTRAINT localization_tables_realm_name_locale_uq UNIQUE (realm, name, locale)
);

-- Phase 4.
CREATE TABLE view_studio.themes (
    id          UUID PRIMARY KEY,
    realm       VARCHAR(255) NOT NULL,
    name        VARCHAR(63)  NOT NULL,
    tokens_json JSONB        NOT NULL DEFAULT '{}'::jsonb,
    revision    INT          NOT NULL DEFAULT 1,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
    created_by  VARCHAR(255),
    updated_by  VARCHAR(255),
    CONSTRAINT themes_realm_name_uq UNIQUE (realm, name)
);

-- Phase 4.
CREATE TABLE view_studio.state_definitions (
    id         UUID PRIMARY KEY,
    realm      VARCHAR(255) NOT NULL,
    name       VARCHAR(63)  NOT NULL,
    base_type  VARCHAR(16)  NOT NULL DEFAULT 'NUMBER',
    rules_json JSONB        NOT NULL DEFAULT '[]'::jsonb,
    revision   INT          NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
    created_by VARCHAR(255),
    updated_by VARCHAR(255),
    CONSTRAINT state_definitions_realm_name_uq UNIQUE (realm, name)
);
