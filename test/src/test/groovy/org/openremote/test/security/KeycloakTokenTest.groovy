/*
 * Copyright 2026, OpenRemote Inc.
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

import jakarta.ws.rs.client.Entity
import jakarta.ws.rs.core.UriBuilder
import org.keycloak.admin.client.CreatedResponseUtil
import org.keycloak.admin.client.resource.ClientResource
import org.keycloak.admin.client.resource.RealmResource as KeycloakRealm
import org.keycloak.representations.AccessTokenResponse
import org.keycloak.representations.idm.ClientRepresentation
import org.keycloak.representations.idm.RoleRepresentation
import org.openremote.manager.asset.AssetStorageService
import org.openremote.manager.security.ManagerIdentityService
import org.openremote.manager.security.ManagerKeycloakIdentityProvider
import org.openremote.manager.setup.SetupService
import org.openremote.model.asset.AssetResource
import org.openremote.model.asset.UserAssetLink
import org.openremote.model.auth.OAuthGrant
import org.openremote.model.auth.OAuthPasswordGrant
import org.openremote.model.auth.OAuthRefreshTokenGrant
import org.openremote.model.query.AssetQuery
import org.openremote.model.security.ClientRole
import org.openremote.model.security.Realm
import org.openremote.model.security.RealmResource
import org.openremote.model.security.RealmRole
import org.openremote.model.security.Role
import org.openremote.model.security.User
import org.openremote.setup.integration.KeycloakTestSetup
import org.openremote.setup.integration.ManagerTestSetup
import org.openremote.test.ManagerContainerTrait
import spock.lang.Shared
import spock.lang.Specification

import static jakarta.ws.rs.core.MediaType.APPLICATION_JSON
import static org.openremote.model.Constants.*

class KeycloakTokenTest extends Specification implements ManagerContainerTrait {

  @Shared KeycloakTestSetup keycloakSetup
  @Shared ManagerTestSetup managerSetup
  @Shared ManagerKeycloakIdentityProvider provider
  @Shared String realm
  @Shared KeycloakRealm building
  @Shared ClientResource openremote

  def setupSpec() {
    def container = startContainer(defaultConfig(), defaultServices())
    def setup = container.getService(SetupService)
    keycloakSetup = setup.getTaskOfType(KeycloakTestSetup)
    managerSetup = setup.getTaskOfType(ManagerTestSetup)
    provider = container.getService(ManagerIdentityService).identityProvider as ManagerKeycloakIdentityProvider
    realm = keycloakSetup.realmBuilding.name
    building = provider.getRealms { it.realm(realm) }
    openremote = building.clients().get(building.clients().findByClientId(KEYCLOAK_CLIENT_ID).first().id)
  }

  def "OpenRemote roles and asset visibility for #user.username"() {
    when: "the user signs in or the service authenticates with its own client credentials"
    def token = tokenFor(user)
    def principal = provider.verify(realm, token)
    def roles = principal.getResourceRoles(KEYCLOAK_CLIENT_ID)

    then:
    principal.userId == user.id
    principal.clientId == (user.serviceAccount ? user.username : KEYCLOAK_CLIENT_ID)
    !principal.hasRealmRole(SUPER_USER_REALM_ROLE)
    principal.hasRealmRole(RESTRICTED_USER_REALM_ROLE) == restricted
    principal.isRestrictedUser() == restricted
    principal.hasRealmRole(KeycloakTestSetup.REALM_ROLE_TEST) == hasCustomRole
    roles.contains(READ_ASSETS_ROLE)
    roles.contains(WRITE_ASSETS_ROLE) == canWrite
    if (user.serviceAccount) {
      assert principal.claims.audience.contains(KEYCLOAK_CLIENT_ID)
      assert roles.containsAll([READ_SERVICES_ROLE, WRITE_SERVICES_ROLE, WRITE_ATTRIBUTES_ROLE])
    } else {
      assert roles.contains(READ_MAP_ROLE)
    }

    and: "only restricted identities need a link to the room"
    def rooms = visibleRooms(token)
    rooms.contains(managerSetup.apartment1HallwayId)
    rooms.contains(managerSetup.apartment2BathroomId) == !restricted

    where:
    user                       | restricted | canWrite | hasCustomRole
    keycloakSetup.testuser2    | false      | false    | false
    keycloakSetup.testuser3    | true       | true     | true
    keycloakSetup.serviceUser  | false      | true     | false
    keycloakSetup.serviceUser2 | true       | true     | false
  }

  def "A master service account can read a different realm as a superuser"() {
    when:
    def service = keycloakSetup.superServiceUser
    def token = tokenFor(service)
    def principal = provider.verify(MASTER_REALM, token)
    def realms = getClientApiTarget(serverUri(serverPort), MASTER_REALM, token).proxy(RealmResource)

    then:
    principal.clientId == service.username
    principal.claims.audience.contains(KEYCLOAK_CLIENT_ID)
    principal.hasRealmRole(SUPER_USER_REALM_ROLE)
    principal.isSuperUser()
    principal.getResourceRoles(KEYCLOAK_CLIENT_ID).containsAll([READ_SERVICES_ROLE, WRITE_SERVICES_ROLE])
    realms.get(null, realm).name == realm
  }

  def "Inherited realm restrictions and composite OpenRemote read permissions apply together"() {
    given: "a user linked to one room and granted only the parent roles"
    def user = createUser()
    def storage = container.getService(AssetStorageService)
    def link = new UserAssetLink(realm, user.id, managerSetup.apartment1HallwayId)
    storage.storeUserAssetLinks([link])
    String name = "restricted-parent-${UUID.randomUUID()}"
    building.roles().create(new RoleRepresentation(name: name))
    def parent = building.roles().get(name)
    parent.addComposites([building.roles().get(RESTRICTED_USER_REALM_ROLE).toRepresentation()])
    building.users().get(user.id).roles().realmLevel().add([parent.toRepresentation()])
    provider.updateUserClientRoles(realm, user.id, KEYCLOAK_CLIENT_ID, ClientRole.READ.value)

    when:
    def token = tokenFor(user)
    def principal = provider.verify(realm, token)
    def roles = principal.getResourceRoles(KEYCLOAK_CLIENT_ID)

    then:
    principal.hasRealmRole(RESTRICTED_USER_REALM_ROLE)
    principal.isRestrictedUser()
    roles.containsAll(ClientRole.READ.composites*.value)
    !roles.contains(WRITE_ASSETS_ROLE)
    visibleRooms(token) == [managerSetup.apartment1HallwayId].toSet()

    cleanup:
    if (link) {
      storage.deleteUserAssetLinks([link])
    }
    parent?.remove()
    if (user) {
      provider.deleteUser(realm, user.id)
    }
  }

  def "An OpenRemote token can retrieve the user's Keycloak account profile"() {
    given: "a user with default account roles"
    def user = createUser()
    def account = UriBuilder.fromUri(provider.keycloakPublicUrl).path("realms").path(realm).path("account/")

    when:
    def token = tokenFor(user)
    def principal = provider.verify(realm, token)

    then:
    principal.claims.audience.contains("account")
    principal.getResourceRoles("account").contains("view-profile")
    getClientTarget(account, token).request(APPLICATION_JSON).get(Map).username == user.username

    cleanup:
    if (user) {
      provider.deleteUser(realm, user.id)
    }
  }

  def "Offline refresh preserves roles and room access for a #kind user"() {
    given: "a user with read access and a link to only one of the two rooms"
    def user = createUser()
    provider.updateUserClientRoles(realm, user.id, KEYCLOAK_CLIENT_ID, READ_ASSETS_ROLE)
    if (restricted) {
      provider.updateUserRealmRoles(realm, user.id, RESTRICTED_USER_REALM_ROLE)
    }
    def storage = container.getService(AssetStorageService)
    def link = new UserAssetLink(realm, user.id, managerSetup.apartment1HallwayId)
    storage.storeUserAssetLinks([link])
    def account = building.users().get(user.id)

    when:
    def grant = signIn(user, "openid offline_access")
    def initial = provider.verify(realm, grant.token)

    then:
    grant.scope.split(" ").contains("offline_access")
    initial.hasResourceRole(READ_ASSETS_ROLE, KEYCLOAK_CLIENT_ID)
    initial.isRestrictedUser() == restricted
    !account.getOfflineSessions(openremote.toRepresentation().id).empty

    when: "only offline sessions remain"
    account.userSessions.each { building.deleteSession(it.id, false) }
    def refreshed = refresh(grant.refreshToken)
    def principal = provider.verify(realm, refreshed.token)

    then:
    account.userSessions.empty
    principal.userId == user.id
    principal.isRestrictedUser() == restricted
    principal.hasResourceRole(READ_ASSETS_ROLE, KEYCLOAK_CLIENT_ID)
    !principal.hasResourceRole(WRITE_ASSETS_ROLE, KEYCLOAK_CLIENT_ID)

    and: "only unrestricted users can still see the unlinked room"
    def rooms = visibleRooms(refreshed.token)
    rooms.contains(managerSetup.apartment1HallwayId)
    rooms.contains(managerSetup.apartment2BathroomId) == !restricted

    cleanup:
    if (link) {
      storage.deleteUserAssetLinks([link])
    }
    if (user) {
      provider.deleteUser(realm, user.id)
    }

    where:
    kind         | restricted
    "regular"    | false
    "restricted" | true
  }

  def "Client and realm roles added after provisioning reach existing users and service accounts"() {
    given: "a separate realm because updating client roles replaces the full role list"
    String name = "tokens-${UUID.randomUUID()}"
    def created = provider.createRealm(new Realm(null, name, "Token tests", true))
    def user = createUser(name)
    def account = new User(username: "reports", serviceAccount: true, enabled: true)
    def service = provider.createUpdateUser(name, account, UUID.randomUUID().toString(), true)
    def roles = provider.getClientRoles(name, KEYCLOAK_CLIENT_ID).toList()

    when: "a new OpenRemote client role is assigned to both accounts"
    String clientRole = "read:reports"
    roles.add(new Role(name: clientRole))
    provider.updateClientRoles(name, KEYCLOAK_CLIENT_ID, roles as Role[])
    provider.updateUserClientRoles(name, user.id, KEYCLOAK_CLIENT_ID, clientRole)
    provider.updateUserClientRoles(name, service.id, KEYCLOAK_CLIENT_ID, clientRole)

    then:
    provider.verify(name, tokenFor(user)).hasResourceRole(clientRole, KEYCLOAK_CLIENT_ID)
    provider.verify(name, tokenFor(service)).hasResourceRole(clientRole, KEYCLOAK_CLIENT_ID)

    when: "a new realm role is added through OpenRemote and assigned to both accounts"
    def realmRole = new RealmRole("report-viewer", "View reports")
    created.setRealmRoles([realmRole] as Set)
    provider.updateRealm(created)
    provider.updateUserRealmRoles(name, user.id, realmRole.name)
    provider.updateUserRealmRoles(name, service.id, realmRole.name)
    def userToken = provider.verify(name, tokenFor(user))
    def serviceToken = provider.verify(name, tokenFor(service))

    then:
    userToken.hasRealmRole(realmRole.name)
    serviceToken.hasRealmRole(realmRole.name)
    userToken.hasResourceRole(clientRole, KEYCLOAK_CLIENT_ID)
    serviceToken.hasResourceRole(clientRole, KEYCLOAK_CLIENT_ID)

    cleanup:
    if (created) {
      provider.deleteRealm(name)
    }
  }

  def "Explicitly mapped third-party roles and audiences survive token refresh"() {
    given:
    def user = createUser()
    String clientId = "reports-${UUID.randomUUID()}"
    def client = new ClientRepresentation(clientId: clientId, protocol: "openid-connect", enabled: true)
    def reportsId = building.clients().create(client).withCloseable {
      CreatedResponseUtil.getCreatedId(it)
    }
    def reports = building.clients().get(reportsId)
    reports.roles().create(new RoleRepresentation(name: "viewer"))
    def role = reports.roles().get("viewer").toRepresentation()
    openremote.scopeMappings.clientLevel(reportsId).add([role])

    when: "the client mapping exists but the user has no role assignment"
    def unassigned = provider.verify(realm, signIn(user).token)

    then:
    !unassigned.hasResourceRole("viewer", clientId)
    !unassigned.claims.audience.contains(clientId)

    when: "the user is granted the mapped role"
    building.users().get(user.id).roles().clientLevel(reportsId).add([role])
    def initial = signIn(user)
    def refreshed = refresh(initial.refreshToken)

    then:
    for (token in [initial.token, refreshed.token]) {
      def principal = provider.verify(realm, token)
      assert principal.clientId == KEYCLOAK_CLIENT_ID
      assert principal.hasResourceRole("viewer", clientId)
      assert principal.claims.audience.contains(clientId)
    }

    cleanup:
    reports?.remove()
    if (user) {
      provider.deleteUser(realm, user.id)
    }
  }

  private AccessTokenResponse signIn(User user, String scope = "openid") {
    exchange(new OAuthPasswordGrant(provider.getTokenUri(realm).toString(), KEYCLOAK_CLIENT_ID, null,
            scope, user.username, user.username))
  }

  private AccessTokenResponse refresh(String refreshToken) {
    // The Keycloak admin client can fall back to a password grant when refresh fails.
    exchange(new OAuthRefreshTokenGrant(provider.getTokenUri(realm).toString(), KEYCLOAK_CLIENT_ID, null,
            null, refreshToken))
  }

  private AccessTokenResponse exchange(OAuthGrant grant) {
    getClientTarget(UriBuilder.fromUri(grant.tokenEndpointUri), null).request(APPLICATION_JSON)
            .post(Entity.form(grant.asMultivaluedMap()), AccessTokenResponse)
  }

  private User createUser(String targetRealm = realm) {
    String username = "token-${UUID.randomUUID()}"
    keycloakSetup.createUser(targetRealm, username, username, "Token", "Test", "${username}@openremote.local", true, null)
  }

  private String tokenFor(User user) {
    user.serviceAccount ? authenticate(container, user.realm, user.username, user.secret) :
            authenticate(container, user.realm, KEYCLOAK_CLIENT_ID, user.username, user.username)
  }

  private Set<String> visibleRooms(String token) {
    def resource = getClientApiTarget(serverUri(serverPort), realm, token).proxy(AssetResource)
    def query = new AssetQuery().ids(managerSetup.apartment1HallwayId, managerSetup.apartment2BathroomId)
    resource.queryAssets(null, query)*.id.toSet()
  }
}
