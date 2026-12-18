/*
 * Copyright 2025, OpenRemote Inc.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
package org.openremote.test.security

import groovy.json.JsonSlurper
import org.keycloak.admin.client.CreatedResponseUtil
import org.keycloak.admin.client.Keycloak
import org.keycloak.admin.client.resource.ClientResource
import org.keycloak.admin.client.resource.IdentityProviderResource
import org.keycloak.admin.client.resource.IdentityProvidersResource
import org.keycloak.representations.idm.ClientRepresentation
import org.keycloak.representations.idm.CredentialRepresentation
import org.keycloak.representations.idm.IdentityProviderMapperRepresentation
import org.keycloak.representations.idm.ProtocolMapperRepresentation
import org.keycloak.representations.idm.RealmRepresentation
import org.keycloak.representations.idm.RoleRepresentation
import org.keycloak.representations.idm.UserRepresentation
import org.openremote.manager.security.ManagerIdentityService
import org.openremote.manager.security.ManagerKeycloakIdentityProvider
import org.openremote.model.Constants
import org.openremote.model.security.ClientRole
import org.openremote.model.security.Realm
import org.openremote.test.ManagerContainerTrait
import spock.lang.Shared
import spock.lang.Specification

import static org.openremote.container.security.IdentityProvider.OR_ADMIN_PASSWORD
import static org.openremote.container.security.IdentityProvider.OR_ADMIN_PASSWORD_DEFAULT
import static org.openremote.container.security.keycloak.KeycloakIdentityProvider.*

class IdentityProviderTest extends Specification implements ManagerContainerTrait {

  private static final String ROLE_RESTORER = "openremote-master-token-role-restorer"
  private static final String ROLE_FILTER = "openremote-master-token-role-filter"

  @Shared
  static ManagerKeycloakIdentityProvider identityProvider

  def setupSpec() {
    def container = startContainer(defaultConfig(), defaultServices())
    identityProvider = container.getService(ManagerIdentityService.class).identityProvider as ManagerKeycloakIdentityProvider
  }

  def "Realm operations"() {
    def realmName = "testrealm"
    def realmDisplayName = "Test Realm"
    def realmEnabled = true

    when: "a realm does not yet exist in the identity provider"
    !identityProvider.realmExists(realmName)

    and: "the realm is created"
    def realm = new Realm(null, realmName, realmDisplayName, realmEnabled)
    identityProvider.createRealm(realm)
    realm = identityProvider.getRealm(realmName)

    then: "the realm exists in the identity provider"
    identityProvider.realmExists(realmName)

    and: "the realm has the correct properties"
    realm.name == realmName
    realm.displayName == realmDisplayName
    realm.enabled == realmEnabled

    when: "the realm is updated"
    realmDisplayName = "Updated Test Realm"
    realm.displayName = realmDisplayName
    identityProvider.updateRealm(realm)

    then: "the realm still exists in the identity provider"
    identityProvider.realmExists(realmName)

    when: "the realm is retrieved"
    realm = identityProvider.getRealm(realmName)

    then: "the realm has the correct properties"
    realm.name == realmName
    realm.displayName == realmDisplayName
    realm.enabled == realmEnabled

    when: "the realm is deleted"
    identityProvider.deleteRealm(realmName)

    then: "the realm no longer exists in the identity provider"
    !identityProvider.realmExists(realmName)

    and: "the realm cannot be retrieved"
    identityProvider.getRealm(realmName) == null
  }

  def "Master OpenRemote access tokens stay compact and retain custom client roles"() {
    def suffix = UUID.randomUUID().toString()
    String beforeUpgradeClient = "reports-$suffix"
    String afterUpgradeClient = "analytics-$suffix"
    def createdRealms = []
    def createdClients = []
    def filterRemoved = false
    Keycloak tokenClient
    def realms = identityProvider.getRealms { it }
    def master = realms.realm(Constants.MASTER_REALM)
    def client = master.clients().get(master.clients().findByClientId(Constants.KEYCLOAK_CLIENT_ID).first().id)
    def admin = master.users().get(master.users().search(Constants.MASTER_REALM_ADMIN_USER, true).first().id)

    expect: "clean setup attaches the filter and keeps the stock scope"
    client.protocolMappers.mappers.count { it.protocolMapper == ROLE_FILTER } == 1
    client.protocolMappers.mappers.count { it.protocolMapper == ROLE_RESTORER } == 1
    client.protocolMappers.mappers.find {
      it.protocolMapper == ROLE_FILTER
    }.config["lightweight.claim"] == "true"
    client.defaultClientScopes.any { it.name == "roles" }

    when: "an existing installation still issues unfiltered tokens"
    def filter = client.protocolMappers.mappers.find { it.protocolMapper == ROLE_FILTER }
    client.protocolMappers.delete(filter.id)
    filterRemoved = true
    grantCustomClientRole(master, admin, beforeUpgradeClient, createdClients)
    String firstRealm = "token-growth-first-$suffix"
    realms.create(new RealmRepresentation(realm: firstRealm, enabled: true))
    createdRealms << firstRealm
    def unfiltered = jwtClaims(masterAccessToken())

    then:
    unfiltered.resource_access[beforeUpgradeClient].roles.contains("viewer")
    (unfiltered.aud as List).contains(beforeUpgradeClient)
    unfiltered.resource_access.containsKey("${firstRealm}-realm".toString())
    (unfiltered.aud as List).contains("${firstRealm}-realm".toString())

    when: "the Manager configures the filter on upgrade and retries at startup"
    identityProvider.configureMasterAccessTokenMapper()
    identityProvider.configureMasterAccessTokenMapper()
    grantCustomClientRole(master, admin, afterUpgradeClient, createdClients)
    tokenClient = masterTokenClient()
    def before = tokenClient.tokenManager().getAccessToken().token
    def beforeClaims = jwtClaims(before)

    then:
    client.protocolMappers.mappers.count { it.protocolMapper == ROLE_FILTER } == 1
    client.protocolMappers.mappers.count { it.protocolMapper == ROLE_RESTORER } == 1
    client.protocolMappers.mappers.find {
      it.protocolMapper == ROLE_FILTER
    }.config["lightweight.claim"] == "true"
    client.defaultClientScopes.any { it.name == "roles" }
    beforeClaims.realm_access.roles.contains(Constants.SUPER_USER_REALM_ROLE)
    beforeClaims.resource_access.openremote.roles.contains(ClientRole.READ_ASSETS.value)
    [beforeUpgradeClient, afterUpgradeClient].every {
      beforeClaims.resource_access[it].roles.contains("viewer") && (beforeClaims.aud as List).contains(it)
    }
    !beforeClaims.resource_access.containsKey("${firstRealm}-realm".toString())
    !(beforeClaims.aud as List).contains("${firstRealm}-realm".toString())

    when: "more realms are added and the session refreshes"
    (1..3).each {
      String name = "token-growth-$it-$suffix"
      realms.create(new RealmRepresentation(realm: name, enabled: true))
      createdRealms << name
    }
    def refreshed = tokenClient.tokenManager().refreshToken().token
    def afterClaims = jwtClaims(refreshed)

    then:
    (afterClaims.realm_access.roles as Set) == (beforeClaims.realm_access.roles as Set)
    (afterClaims.aud as Set) == (beforeClaims.aud as Set)
    afterClaims.resource_access == beforeClaims.resource_access
    refreshed.length() == before.length()

    cleanup:
    tokenClient?.close()
    if (filterRemoved) {
      identityProvider.configureMasterAccessTokenMapper()
    }
    createdClients.each { master.clients().get(it).remove() }
    createdRealms.each { realms.realm(it).remove() }
  }

  def "Mapper-supplied account roles retain their audience in master OpenRemote tokens"() {
    def username = "token-account-${UUID.randomUUID()}"
    def password = UUID.randomUUID().toString()
    def master = identityProvider.getRealms { it.realm(Constants.MASTER_REALM) }
    def client = master.clients().get(master.clients().findByClientId(Constants.KEYCLOAK_CLIENT_ID).first().id)
    String userId
    String mapperId

    when: "a temporary user has no assigned account roles"
    def account = new UserRepresentation(username: username, firstName: "Token", lastName: "Test",
    email: "$username@example.com", emailVerified: true, enabled: true, requiredActions: [],
    credentials: [
      new CredentialRepresentation(type: CredentialRepresentation.PASSWORD,
      value: password, temporary: false)
    ])
    master.users().create(account).withCloseable { userId = CreatedResponseUtil.getCreatedId(it) }
    def realmRoles = master.users().get(userId).roles().realmLevel()
    realmRoles.remove(realmRoles.listAll())
    def beforeClaims = jwtClaims(masterTokenClient(username, password).withCloseable {
      it.tokenManager().grantToken().token
    })

    then:
    beforeClaims.resource_access?.account == null
    beforeClaims.aud != "account"

    when: "Keycloak hardcodes the account role into the token"
    def mapper = new ProtocolMapperRepresentation(name: username, protocol: "openid-connect",
    protocolMapper: "oidc-hardcoded-role-mapper", config: [role: "account.view-profile"])
    client.protocolMappers.createMapper(mapper).withCloseable {
      mapperId = CreatedResponseUtil.getCreatedId(it)
    }
    def claims = jwtClaims(masterTokenClient(username, password).withCloseable {
      it.tokenManager().grantToken().token
    })

    then:
    claims.resource_access.account.roles.contains("view-profile")
    claims.aud == "account"

    cleanup:
    if (mapperId != null) {
      client.protocolMappers.delete(mapperId)
    }
    if (userId != null) {
      master.users().get(userId).remove()
    }
  }

  private static void grantCustomClientRole(def master, def user, String clientId, List<String> createdClients) {
    String id
    master.clients().create(new ClientRepresentation(clientId: clientId, protocol: "openid-connect", enabled: true))
    .withCloseable {
      id = CreatedResponseUtil.getCreatedId(it)
      createdClients << id
    }
    ClientResource client = master.clients().get(id)
    client.roles().create(new RoleRepresentation(name: "viewer"))
    user.roles().clientLevel(id).add([client.roles().get("viewer").toRepresentation()])
  }

  private String masterAccessToken() {
    masterTokenClient().withCloseable { it.tokenManager().grantToken().token }
  }

  private Keycloak masterTokenClient(String username = Constants.MASTER_REALM_ADMIN_USER,
          String password = defaultConfig().getOrDefault(OR_ADMIN_PASSWORD, OR_ADMIN_PASSWORD_DEFAULT)) {
    def config = defaultConfig()
    def host = config.getOrDefault(OR_KEYCLOAK_HOST, OR_KEYCLOAK_HOST_DEFAULT)
    def port = config.getOrDefault(OR_KEYCLOAK_PORT, OR_KEYCLOAK_PORT_DEFAULT.toString())
    def path = config.getOrDefault(OR_KEYCLOAK_PATH, OR_KEYCLOAK_PATH_DEFAULT)
    def serverUrl = "http://$host:$port/${path.replaceFirst('^/+', '')}"
    Keycloak.getInstance(serverUrl, Constants.MASTER_REALM, username, password, Constants.KEYCLOAK_CLIENT_ID)
  }

  private static Map jwtClaims(String token) {
    new JsonSlurper().parse(Base64.urlDecoder.decode(token.split("\\.")[1])) as Map
  }

  def "Configure Keycloak chaining"() {
    def realmName = Constants.MASTER_REALM
    def idpAlias = "keycloak-oidc"

    when: "an identity provider is created in the realm"
    Map<String, String> idpConfig = new HashMap<>()
    idpConfig.put("clientId", "test-client")
    idpConfig.put("clientSecret", "test-client-secret")
    idpConfig.put("clientAuthMethod", "client_secret_basic")
    idpConfig.put("syncMode", "FORCE")
    idpConfig.put("filteredByClaim", "true")
    idpConfig.put("claimFilterName", "claimName")
    idpConfig.put("claimFilterValue", "claimValue")
    identityProvider.createUpdateIdentityProvider(realmName, idpAlias, "oidc", "IdP Name", idpConfig)

    then: "the identity provider is created in the realm"
    identityProvider.getRealms { realmsResource ->
      IdentityProvidersResource identityProvidersResource = realmsResource.realm(realmName).identityProviders()
      def ipr = identityProvidersResource.findAll().stream().filter(ipr -> idpAlias == ipr.getAlias()).findFirst()
      assert ipr.isPresent()
      assert ipr.get().getProviderId() == "oidc"
      assert ipr.get().getDisplayName() == "IdP Name"
      return null
    } == null

    and: "the identity provider configuration matches"
    identityProvider.getRealms { realmsResource ->
      IdentityProvidersResource identityProvidersResource = realmsResource.realm(realmName).identityProviders()
      Map<String, String> storedConfig = identityProvidersResource.findAll().stream().filter(ipr -> idpAlias == ipr.getAlias()).findFirst().get().getConfig()

      assert idpConfig.size() == storedConfig.size()
      idpConfig.each { key, value ->
        if (key != "clientSecret") {
          // clientSecret is not returned by Keycloak for security reasons
          assert storedConfig.get(key) == value
        }
      }

      return null
    } == null

    when: "identity provider role mappers are created for all roles"
    ClientRole.ALL_ROLES.forEach(role -> {
      String mapperName = role.replaceAll(":", " ")

      Map<String, String> mapperConfig = new HashMap<>()
      mapperConfig.put("syncMode", "FORCE")
      mapperConfig.put("claim", "cloudRoles")
      mapperConfig.put("claim.value", role)
      mapperConfig.put("role", "openremote." + role)

      identityProvider.createUpdateIdentityProviderMapper(realmName, idpAlias, mapperName, "oidc-role-idp-mapper", mapperConfig)
    })

    then: "the identity provider role mappers are created"
    identityProvider.getRealms { realmsResource ->
      IdentityProviderResource idpResource = realmsResource.realm(realmName).identityProviders().get(idpAlias)
      List<IdentityProviderMapperRepresentation> mappers = idpResource.getMappers()

      assert mappers.size() == ClientRole.ALL_ROLES.size()

      mappers.each { mapper ->
        Map<String, String> storedConfig = mapper.getConfig()
        String role = storedConfig.get("claim.value")

        assert ClientRole.ALL_ROLES.contains(role)
        assert storedConfig.get("syncMode") == "FORCE"
        assert storedConfig.get("claim") == "cloudRoles"
        assert storedConfig.get("role") == "openremote." + role
      }

      return null
    } == null

    when: "the browser authentication flow is configured to redirect to the identity provider"
    identityProvider.addAuthenticationExecutionConfig(realmName, "browser", "identity-provider-redirector", idpAlias, Map.of("defaultProvider", idpAlias))

    then: "the authentication flow is updated"
    identityProvider.getRealms { realmsResource ->
      def flows = realmsResource.realm(realmName).flows().getFlows()
      def browserFlow = flows.stream().filter { afr ->
        afr.getAlias() == "browser"
      }.findFirst().get()
      def iprExecutions = browserFlow.getAuthenticationExecutions().stream().filter(execution -> execution.getAuthenticator() == "identity-provider-redirector").toList()
      assert iprExecutions.size() == 1
      assert iprExecutions.get(0).getAuthenticatorConfig() == idpAlias
      return null
    } == null

    when: "identity provider role mappers are modified for all roles"
    ClientRole.ALL_ROLES.forEach(role -> {
      String mapperName = role.replaceAll(":", " ")

      Map<String, String> mapperConfig = new HashMap<>()
      mapperConfig.put("syncMode", "INHERIT")
      mapperConfig.put("claim", "cloudRoles")
      mapperConfig.put("claim.value", role)
      mapperConfig.put("role", "openremote." + role)

      identityProvider.createUpdateIdentityProviderMapper(realmName, idpAlias, mapperName, "oidc-role-idp-mapper", mapperConfig)
    })

    then: "the identity provider role mappers are updated"
    identityProvider.getRealms { realmsResource ->
      IdentityProviderResource idpResource = realmsResource.realm(realmName).identityProviders().get(idpAlias)
      List<IdentityProviderMapperRepresentation> mappers = idpResource.getMappers()

      assert mappers.size() == ClientRole.ALL_ROLES.size()

      mappers.each { mapper ->
        Map<String, String> storedConfig = mapper.getConfig()
        String role = storedConfig.get("claim.value")

        assert ClientRole.ALL_ROLES.contains(role)
        assert storedConfig.get("syncMode") == "INHERIT"
        assert storedConfig.get("claim") == "cloudRoles"
        assert storedConfig.get("role") == "openremote." + role
      }

      return null
    } == null
  }
}
