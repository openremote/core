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

  private static final String ROLE_RESTORER = "openremote-master-token-role-restorer"
  private static final String ROLE_FILTER = "openremote-master-token-role-filter"

  private final ResteasyWebTarget target = Mock()
  private final ManagerKeycloakIdentityProvider provider = new ManagerKeycloakIdentityProvider()

  def setup() {
    provider.keycloakTarget = target
  }

  def "skips master client configuration when Keycloak advertises only the filter"() {
    given:
    def serverInfo = serverInfoWithMappers(ROLE_FILTER)

    when:
    provider.configureMasterAccessTokenMapper()

    then:
    1 * target.proxy(ServerInfoResource.class) >> serverInfo
    0 * target._
  }

  def "skips mapper setup when the master OpenRemote client is missing"() {
    given:
    target.proxy(ServerInfoResource.class) >> serverInfoWithMappers(ROLE_FILTER, ROLE_RESTORER)
    def clients = mockMasterClients()

    when:
    provider.configureMasterAccessTokenMapper()

    then:
    1 * clients.findByClientId(KEYCLOAK_CLIENT_ID) >> []
    0 * clients._
  }

  def "reports a forbidden response when Keycloak rejects mapper creation"() {
    given:
    target.proxy(ServerInfoResource.class) >> serverInfoWithMappers(ROLE_FILTER, ROLE_RESTORER)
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
    mappers.getMappers() >> [new ProtocolMapperRepresentation(protocolMapper: ROLE_RESTORER)]

    when:
    provider.configureMasterAccessTokenMapper()

    then:
    def error = thrown(IllegalStateException)
    error.message == "Could not enable mapper 'OpenRemote master token role filter' on master/openremote (HTTP 403)"
    1 * mappers.createMapper(_ as ProtocolMapperRepresentation) >> response
    1 * response.close()
  }


  def "fills in missing flags after discovering an existing filter"() {
    given:
    target.proxy(ServerInfoResource.class) >> serverInfoWithMappers(ROLE_FILTER, ROLE_RESTORER)
    def filter = new ProtocolMapperRepresentation(id: "filter", protocolMapper: ROLE_FILTER,
    config: ["access.token.claim": "true", "custom": "kept"])
    def mappers = mockMasterMappers()
    mappers.getMappers() >> [new ProtocolMapperRepresentation(protocolMapper: ROLE_RESTORER), filter]

    when:
    provider.configureMasterAccessTokenMapper()

    then:
    1 * mappers.update("filter", {
      it.config == [
        "access.token.claim": "true", "introspection.token.claim": "true",
        "lightweight.claim": "true", "custom": "kept"
      ]
    })
    0 * mappers.createMapper(_)
  }

  def "validates the filter discovered after a concurrent install"() {
    given:
    target.proxy(ServerInfoResource.class) >> serverInfoWithMappers(ROLE_FILTER, ROLE_RESTORER)
    def restorer = new ProtocolMapperRepresentation(protocolMapper: ROLE_RESTORER)
    def filter = new ProtocolMapperRepresentation(name: "OpenRemote master token role filter",
    protocolMapper: ROLE_FILTER, config: ["access.token.claim": "false"])
    def mappers = mockMasterMappers()
    mappers.getMappers() >>> [[restorer], [restorer], [restorer, filter]]
    mappers.createMapper(_ as ProtocolMapperRepresentation) >> Stub(Response) {
      getStatus() >> Response.Status.CONFLICT.statusCode
    }

    when:
    provider.configureMasterAccessTokenMapper()

    then:
    def error = thrown(IllegalStateException)
    error.message.contains("master/openremote requires access.token.claim=true")
    0 * mappers.update(_, _)
  }

  def "reports the conflicting provider when a different mapper uses the filter name"() {
    given:
    target.proxy(ServerInfoResource.class) >> serverInfoWithMappers(ROLE_FILTER, ROLE_RESTORER)
    def restorer = new ProtocolMapperRepresentation(protocolMapper: ROLE_RESTORER)
    def collision = new ProtocolMapperRepresentation(name: "OpenRemote master token role filter",
    protocolMapper: "custom-provider")
    def mappers = mockMasterMappers()
    mappers.getMappers() >> [restorer, collision]
    mappers.createMapper(_ as ProtocolMapperRepresentation) >> Stub(Response) {
      getStatus() >> Response.Status.CONFLICT.statusCode
    }

    when:
    provider.configureMasterAccessTokenMapper()

    then:
    def error = thrown(IllegalStateException)
    error.message.contains("master/openremote is used by provider 'custom-provider'. Rename it")
  }

  private ProtocolMappersResource mockMasterMappers() {
    def clients = mockMasterClients()
    def client = Stub(ClientResource)
    def mappers = Mock(ProtocolMappersResource)
    clients.findByClientId(KEYCLOAK_CLIENT_ID) >> [new ClientRepresentation(id: "master-openremote-client-id")]
    clients.get("master-openremote-client-id") >> client
    client.getProtocolMappers() >> mappers
    mappers
  }

  private ServerInfoResource serverInfoWithMappers(String... mapperIds) {
    def info = new ServerInfoRepresentation(protocolMapperTypes: [
      "openid-connect": mapperIds.collect { new ProtocolMapperTypeRepresentation(id: it) }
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
