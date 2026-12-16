/*
 * View Studio for OpenRemote
 * Copyright (C) 2026 Can Otruş <canotrus@gmail.com>
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

package org.viewstudio.web;

import jakarta.ws.rs.WebApplicationException;
import jakarta.ws.rs.core.Response;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Set;
import org.viewstudio.ViewStudioService;
import org.viewstudio.testing.TestCase;

/**
 * How {@link ViewStudioResource#run} authorises a request for the realm of the path, for a super user on any
 * realm and for an ordinary user on a foreign realm. Also the target realm ({@code ?targetRealm=}) for super users,
 * and its refusal for everybody else.
 *
 * <p>The platform calls are the real 1.36.0 code where it can run without a container: {@code isSuperUser()},
 * {@code hasResourceRoleOrIsSuperUser(...)} and {@code isRealmAccessibleByUser(...)} are default methods of
 * {@code AuthContext} and are not overridden here. Only what needs the container is replaced: the token's realm and
 * roles, the request realm (in the Manager the path segment, copied into the {@code Realm} header by
 * {@code RealmPathExtractorFilter}), and {@code isRealmActiveAndAccessible(String)}, whose 1.36.0 implementation
 * ({@code ManagerKeycloakIdentityProvider}, read with javap) is, for an existing and active realm, exactly
 * {@code isRealmAccessibleByUser(realm)}.
 *
 * <p>What this test cannot show: in front of the extension, {@code JWTAuthenticationFilter} verifies the token
 * against the realm of the path ({@code TokenVerifierImpl.verify(realm, token)}: that realm's keys and issuer), so a
 * token of {@code master} on {@code /api/<other>/...} is answered 401 before any resource runs (docs/api.md,
 * Roles).
 */
public class ViewStudioResourceRealmTest extends TestCase {

  /** A resource whose request comes from a token of {@code tokenRealm} on the path realm {@code pathRealm}. */
  private static final class Probe extends ViewStudioResource {
    private final String pathRealm;
    private final String tokenRealm;
    private final Set<String> realmRoles;
    private final Set<String> clientRoles;
    /** The values of {@code ?targetRealm=}. */
    List<String> target = List.of();
    /** The realms that exist and are active (null: every realm). */
    Set<String> existing;
    Call seen;

    Probe(ViewStudioService service, String pathRealm, String tokenRealm, Set<String> realmRoles, Set<String> clientRoles) {
      super(service);
      this.pathRealm = pathRealm;
      this.tokenRealm = tokenRealm;
      this.realmRoles = realmRoles;
      this.clientRoles = clientRoles;
    }

    @Override
    public String getRequestRealmName() {
      return pathRealm;
    }

    @Override
    public String getAuthenticatedRealmName() {
      return tokenRealm;
    }

    @Override
    public String getUsername() {
      return "user";
    }

    @Override
    public boolean hasRealmRole(String role) {
      return realmRoles.contains(role);
    }

    @Override
    public boolean hasResourceRole(String role, String client) {
      return "openremote".equals(client) && clientRoles.contains(role);
    }

    @Override
    public boolean isRealmActiveAndAccessible(String realm) {
      // 1.36.0: false for an unknown or inactive realm (getRealm gives null); for an existing, active realm the
      // platform's own rule (super user, or the user's own realm).
      return (existing == null || existing.contains(realm)) && isRealmAccessibleByUser(realm);
    }

    @Override
    List<String> targetRealmValues() {
      return target;
    }

    Probe target(String... values) {
      this.target = List.of(values);
      return this;
    }

    Response call() {
      return run("test", c -> {
        seen = c;
        return Response.noContent().build();
      });
    }
  }

  /** A service that is available (the migration ran), set through its private status as {@code start} does. */
  private static ViewStudioService availableService() throws Exception {
    ViewStudioService service = new ViewStudioService();
    Class<?> statusType = null;
    for (Class<?> c : ViewStudioService.class.getDeclaredClasses()) {
      if (c.getSimpleName().equals("Status")) {
        statusType = c;
      }
    }
    if (statusType == null) {
      throw new IllegalStateException("ViewStudioService.Status not found");
    }
    Constructor<?> ctor = statusType.getDeclaredConstructors()[0];
    ctor.setAccessible(true);
    Object status = ctor.newInstance(true, null, null, 2);
    Field field = ViewStudioService.class.getDeclaredField("status");
    field.setAccessible(true);
    field.set(service, status);
    return service;
  }

  private static final Set<String> NONE = Set.of();

  public void testSuperUserHasReadWriteAndAdminOnEveryRealm() throws Exception {
    ViewStudioService service = availableService();
    assertTrue(service.isAvailable(), "service available");
    for (String realm : new String[] {"master", "tenant-a", "other"}) {
      Probe probe = new Probe(service, realm, "master", Set.of("admin"), NONE);
      Response r = probe.call();
      assertEquals(204, r.getStatus(), "handler ran on " + realm);
      assertEquals(realm, probe.seen.realm(), "the realm is the one of the path");
      Roles.Caller caller = probe.seen.caller();
      assertTrue(caller.canRead(), "R on " + realm);
      assertTrue(caller.canWriteViews(), "W on " + realm);
      assertTrue(caller.canWriteWidgets(), "A on " + realm);
    }
  }

  public void testUserOfOneRealmIsRefusedOnAnother() throws Exception {
    ViewStudioService service = availableService();
    Probe probe =
        new Probe(service, "other", "tenant-a", NONE, Set.of("read:insights", "write:insights", "write:admin"));
    WebApplicationException e =
        assertThrows(WebApplicationException.class, probe::call, "foreign realm refused");
    assertEquals(403, e.getResponse().getStatus(), "403 from the platform's realm check");
    assertTrue(probe.seen == null, "handler not run");
  }

  public void testRealmAdminOfAnotherRealmIsNoSuperUser() throws Exception {
    ViewStudioService service = availableService();
    // The realm role admin makes a super user only in master (AuthContext.isSuperUser of 1.36.0).
    Probe foreign = new Probe(service, "other", "tenant-a", Set.of("admin"), NONE);
    assertThrows(WebApplicationException.class, foreign::call, "admin of tenant-a on other");
    Probe own = new Probe(service, "tenant-a", "tenant-a", Set.of("admin"), Set.of("read:insights"));
    assertEquals(204, own.call().getStatus(), "own realm");
    assertTrue(own.seen.caller().canRead(), "R from the client role");
    assertFalse(own.seen.caller().canWriteViews() || own.seen.caller().canWriteWidgets(), "no W, no A");
  }

  public void testOrdinaryUserKeepsTheirRolesInTheirRealm() throws Exception {
    ViewStudioService service = availableService();
    Probe editor = new Probe(service, "tenant-a", "tenant-a", NONE, Set.of("write:insights"));
    assertEquals(204, editor.call().getStatus(), "own realm");
    assertTrue(editor.seen.caller().canRead() && editor.seen.caller().canWriteViews(), "R and W");
    assertFalse(editor.seen.caller().canWriteWidgets(), "no A");
    Probe none = new Probe(service, "tenant-a", "tenant-a", NONE, NONE);
    assertEquals(204, none.call().getStatus(), "handler decides about R itself");
    assertFalse(none.seen.caller().canRead(), "no R without a role");
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The target realm

  private static String body(Response r) {
    return new String((byte[]) r.getEntity(), StandardCharsets.UTF_8);
  }

  public void testSuperUserWorksOnTheTargetRealm() throws Exception {
    ViewStudioService service = availableService();
    Probe probe = new Probe(service, "master", "master", Set.of("admin"), NONE).target("plant-2");
    assertEquals(204, probe.call().getStatus(), "handler ran");
    assertEquals("plant-2", probe.seen.realm(), "the effective realm is the target realm");
    assertEquals("master", probe.seen.scope().pathRealm(), "the path realm is kept for the URLs");
    assertEquals("plant-2", probe.seen.scope().targetRealm(), "cross realm");
    assertEquals("user", probe.seen.username(), "audit fields record the real user");
    Roles.Caller caller = probe.seen.caller();
    assertTrue(caller.canRead() && caller.canWriteViews() && caller.canWriteWidgets(), "R, W and A on the target");
    assertEquals(
        "/api/master/view-studio/views/x?targetRealm=plant-2", probe.seen.scope().url("/views/x"), "generated URLs");
  }

  public void testTargetRealmAbsentOrEqualIsThePathRealm() throws Exception {
    ViewStudioService service = availableService();
    Probe absent = new Probe(service, "master", "master", Set.of("admin"), NONE);
    assertEquals(204, absent.call().getStatus(), "absent");
    assertEquals("master", absent.seen.realm(), "path realm");
    assertFalse(absent.seen.scope().crossRealm(), "not cross realm");
    assertEquals("/api/master/view-studio/views/x", absent.seen.scope().url("/views/x"), "no parameter in URLs");
    Probe same = new Probe(service, "master", "master", Set.of("admin"), NONE).target("master");
    assertEquals(204, same.call().getStatus(), "equal to the path realm");
    assertFalse(same.seen.scope().crossRealm(), "a no-op");
    // A user who is not a super user may name their own realm: also a no-op.
    Probe own = new Probe(service, "tenant-a", "tenant-a", NONE, Set.of("read:insights")).target("tenant-a");
    assertEquals(204, own.call().getStatus(), "own realm named by an ordinary user");
    assertEquals("tenant-a", own.seen.realm(), "own realm");
  }

  public void testTargetRealmFromAnOrdinaryUserIsRefused() throws Exception {
    ViewStudioService service = availableService();
    for (String target : new String[] {"other", "master", "does-not-exist"}) {
      Probe probe =
          new Probe(service, "tenant-a", "tenant-a", NONE, Set.of("read:insights", "write:insights", "write:admin"))
              .target(target);
      probe.existing = Set.of("master", "tenant-a", "other");
      Response r = probe.call();
      assertEquals(403, r.getStatus(), "refused for " + target);
      assertTrue(body(r).contains("\"FORBIDDEN\""), "error body for " + target);
      assertTrue(body(r).contains(RequestRealm.NOT_SUPER_USER), "the same message whether " + target + " exists or not");
      assertTrue(probe.seen == null, "handler not run for " + target);
    }
  }

  public void testRealmAdminOfAnotherRealmMayNotNameATargetRealm() throws Exception {
    ViewStudioService service = availableService();
    Probe probe = new Probe(service, "tenant-a", "tenant-a", Set.of("admin"), NONE).target("master");
    assertEquals(403, probe.call().getStatus(), "admin of tenant-a is no super user");
    assertTrue(probe.seen == null, "handler not run");
  }

  public void testUnknownOrDisabledTargetRealmIsRefusedByThePlatform() throws Exception {
    ViewStudioService service = availableService();
    Probe probe = new Probe(service, "master", "master", Set.of("admin"), NONE).target("gone");
    probe.existing = Set.of("master", "plant-2");
    WebApplicationException e = assertThrows(WebApplicationException.class, probe::call, "unknown realm");
    assertEquals(403, e.getResponse().getStatus(), "403 as the platform's isRealmActiveAndAccessible answers");
    assertTrue(probe.seen == null, "handler not run");
  }

  public void testMalformedTargetRealmIs400() throws Exception {
    ViewStudioService service = availableService();
    for (List<String> values : List.of(List.of(""), List.of("a b"), List.of("x/../y"), List.of("a", "b"))) {
      Probe probe = new Probe(service, "master", "master", Set.of("admin"), NONE);
      probe.target = values;
      Response r = probe.call();
      assertEquals(400, r.getStatus(), "400 for " + values);
      assertTrue(body(r).contains("\"path\":\"targetRealm\""), "detail path for " + values);
      assertTrue(probe.seen == null, "handler not run for " + values);
    }
  }
}
