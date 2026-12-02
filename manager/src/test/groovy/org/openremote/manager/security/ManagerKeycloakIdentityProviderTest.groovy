/*
 * Copyright 2017, OpenRemote Inc.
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
package org.openremote.manager.security

import jakarta.ws.rs.core.Response
import org.jboss.resteasy.client.jaxrs.ResteasyWebTarget
import org.keycloak.admin.client.resource.ClientResource
import org.keycloak.admin.client.resource.ClientsResource
import org.keycloak.admin.client.resource.ProtocolMappersResource
import org.keycloak.admin.client.resource.RealmResource
import org.keycloak.admin.client.resource.RealmsResource
import org.keycloak.admin.client.resource.ServerInfoResource
import org.keycloak.representations.idm.ClientRepresentation
import org.keycloak.representations.idm.ProtocolMapperRepresentation
import org.keycloak.representations.idm.ProtocolMapperTypeRepresentation
import org.keycloak.representations.info.ServerInfoRepresentation
import spock.lang.Specification

import static org.openremote.model.Constants.KEYCLOAK_CLIENT_ID
import static org.openremote.model.Constants.MASTER_REALM

class ManagerKeycloakIdentityProviderTest extends Specification {

  private static final String ROLE_FILTER = "openremote-master-token-role-filter"

  private final ResteasyWebTarget target = Mock()
  private final ManagerKeycloakIdentityProvider provider = new ManagerKeycloakIdentityProvider()

  def setup() {
    provider.keycloakTarget = target
  }

  def "skips master client configuration when Keycloak does not advertise the role filter"() {
    given:
    def serverInfo = serverInfoWithMapper("oidc-usermodel-client-role-mapper")

    when:
    provider.configureMasterAccessTokenMapper()

    then:
    1 * target.proxy(ServerInfoResource.class) >> serverInfo
    0 * target._
  }

  def "skips mapper setup when the master OpenRemote client is missing"() {
    given:
    target.proxy(ServerInfoResource.class) >> serverInfoWithMapper(ROLE_FILTER)
    def clients = mockMasterClients()

    when:
    provider.configureMasterAccessTokenMapper()

    then:
    1 * clients.findByClientId(KEYCLOAK_CLIENT_ID) >> []
    0 * clients._
  }

  def "reports a forbidden response when Keycloak rejects mapper creation"() {
    given:
    target.proxy(ServerInfoResource.class) >> serverInfoWithMapper(ROLE_FILTER)
    def clients = mockMasterClients()
    def mappers = Mock(ProtocolMappersResource)
    def response = Mock(Response) {
      getStatus() >> Response.Status.FORBIDDEN.statusCode
    }
    def clientId = "master-openremote-client-id"
    clients.findByClientId(KEYCLOAK_CLIENT_ID) >> [new ClientRepresentation(id: clientId)]
    def client = Stub(ClientResource)
    client.getProtocolMappers() >> mappers
    clients.get(clientId) >> client
    mappers.getMappers() >> []

    when:
    provider.configureMasterAccessTokenMapper()

    then:
    def error = thrown(IllegalStateException)
    error.message == "Could not enable the OpenRemote master token role filter (HTTP 403)"
    1 * mappers.createMapper(_ as ProtocolMapperRepresentation) >> response
    1 * response.close()
  }

  private ServerInfoResource serverInfoWithMapper(String mapperId) {
    def info = new ServerInfoRepresentation(protocolMapperTypes: [
      "openid-connect": [new ProtocolMapperTypeRepresentation(id: mapperId)]
    ])
    Stub(ServerInfoResource) {
      getInfo() >> info
    }
  }

  private ClientsResource mockMasterClients() {
    def clients = Mock(ClientsResource)
    def realm = Stub(RealmResource)
    realm.clients() >> clients
    def realms = Stub(RealmsResource)
    realms.realm(MASTER_REALM) >> realm
    target.proxy(RealmsResource.class) >> realms
    clients
  }
}
