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

import jakarta.servlet.http.HttpServletRequest;
import jakarta.ws.rs.DELETE;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.PATCH;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.PUT;
import jakarta.ws.rs.core.MultivaluedHashMap;
import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.core.SecurityContext;
import jakarta.ws.rs.core.UriInfo;
import java.io.IOException;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import java.util.stream.Stream;
import org.openremote.container.web.WebResource;
import org.viewstudio.ViewStudioService;
import org.viewstudio.testing.TestCase;

/**
 * Every resource method takes its realm from the one rule ({@code ViewStudioResource.requestRealm}, docs/api.md
 * Conventions "Realm of a request"), and nothing in the resources reads a realm any other way.
 *
 * <ul>
 *   <li>Behaviour: every endpoint of {@link ResourceContractTest#RESOURCES} is invoked with a request of a user who
 *       is not a super user, on the path realm {@code tenant-a}, with {@code ?targetRealm=other}. Each must answer
 *       the rule's 403 before anything else happens (the service is not even started: a method that did any work
 *       before the rule, or outside {@code run}, fails here with an exception or another answer).
 *   <li>Source: no resource file except {@code ViewStudioResource} and {@code RequestRealm} names the platform's
 *       request realm, the request objects or a realm parameter of its own.
 * </ul>
 */
public class RequestRealmRuleTest extends TestCase {

  private static final Path WEB_SOURCES = Path.of("src/main/java/org/viewstudio/web");

  /** A proxy of an interface whose methods answer null, false or 0, except those given. */
  private static <T> T proxy(Class<T> type, java.util.function.BiFunction<String, Object[], Object> answer) {
    Object p =
        Proxy.newProxyInstance(
            RequestRealmRuleTest.class.getClassLoader(),
            new Class<?>[] {type},
            (self, method, args) -> {
              Object a = answer.apply(method.getName(), args);
              if (a != null) {
                return a;
              }
              Class<?> r = method.getReturnType();
              if (r == boolean.class) {
                return false;
              }
              if (r == int.class || r == long.class || r == short.class || r == byte.class) {
                return r == long.class ? (Object) 0L : (Object) 0;
              }
              if (method.getName().equals("toString")) {
                return type.getSimpleName() + " proxy";
              }
              if (method.getName().equals("hashCode")) {
                return System.identityHashCode(self);
              }
              if (method.getName().equals("equals")) {
                return self == args[0];
              }
              return null;
            });
    return type.cast(p);
  }

  private static void inject(Object resource, String field, Object value) throws ReflectiveOperationException {
    Field f = WebResource.class.getDeclaredField(field);
    f.setAccessible(true);
    f.set(resource, value);
  }

  private static boolean isEndpoint(Method m) {
    return m.isAnnotationPresent(GET.class)
        || m.isAnnotationPresent(POST.class)
        || m.isAnnotationPresent(PUT.class)
        || m.isAnnotationPresent(DELETE.class)
        || m.isAnnotationPresent(PATCH.class);
  }

  private static Object defaultValue(Class<?> type) {
    if (type == boolean.class) {
      return false;
    }
    if (type == int.class) {
      return 0;
    }
    if (type == long.class) {
      return 0L;
    }
    return null;
  }

  /** A resource whose request is: path realm {@code tenant-a}, no super user, {@code ?targetRealm=other}. */
  private static Object resourceForAnOrdinaryUser(Class<?> type) throws ReflectiveOperationException {
    Object resource = type.getConstructor(ViewStudioService.class).newInstance(new ViewStudioService());
    inject(resource, "request", proxy(HttpServletRequest.class, (name, args) ->
        name.equals("getHeader") && "Realm".equals(args[0]) ? "tenant-a" : null));
    MultivaluedHashMap<String, String> query = new MultivaluedHashMap<>();
    query.add(RequestRealm.PARAMETER, "other");
    inject(resource, "uriInfo", proxy(UriInfo.class, (name, args) ->
        name.equals("getQueryParameters") ? query : null));
    // No principal: not authenticated, so isSuperUser() is false (as for any user who is not a super user).
    inject(resource, "securityContext", proxy(SecurityContext.class, (name, args) -> null));
    return resource;
  }

  public void testEveryEndpointAnswersTheRealmRuleFirst() throws Exception {
    Set<String> checked = new TreeSet<>();
    for (Class<?> type : ResourceContractTest.RESOURCES) {
      assertTrue(ViewStudioResource.class.isAssignableFrom(type), type.getSimpleName() + " is a ViewStudioResource");
      Object resource = resourceForAnOrdinaryUser(type);
      for (Method m : type.getDeclaredMethods()) {
        if (!isEndpoint(m)) {
          continue;
        }
        String name = type.getSimpleName() + "." + m.getName();
        Object[] args = Stream.of(m.getParameterTypes()).map(RequestRealmRuleTest::defaultValue).toArray();
        Response r;
        try {
          r = (Response) m.invoke(resource, args);
        } catch (InvocationTargetException e) {
          throw new AssertionError(name + " did not answer the realm rule first: " + e.getCause(), e.getCause());
        }
        assertEquals(403, r.getStatus(), name + " answers 403 for a target realm of an ordinary user");
        String body = new String((byte[]) r.getEntity(), StandardCharsets.UTF_8);
        assertTrue(body.contains(RequestRealm.NOT_SUPER_USER), name + " answers with the rule's message: " + body);
        checked.add(name);
      }
    }
    assertEquals(ResourceContractTest.EXPECTED.size(), checked.size(), "every endpoint was checked: " + checked);
  }

  /** The text of a Java source without comments (good enough for our own sources: no comment markers in strings). */
  private static String code(Path file) throws IOException {
    String text = Files.readString(file, StandardCharsets.UTF_8);
    return text.replaceAll("(?s)/\\*.*?\\*/", "").replaceAll("//[^\\n]*", "");
  }

  public void testNoResourceReadsARealmByItself() throws IOException {
    assertTrue(Files.isDirectory(WEB_SOURCES), "sources found (the tests run in view-studio/backend, as build.sh does)");
    List<String> forbidden =
        List.of(
            "getRequestRealmName",
            "getRequestRealm(",
            "getAuthenticatedRealm",
            "uriInfo",
            "httpHeaders",
            "request.",
            "HttpServletRequest",
            "@Context",
            "@PathParam(\"realm\")",
            "@QueryParam(\"realm\")",
            "@QueryParam(\"targetRealm\")",
            "@QueryParam(RequestRealm",
            "@HeaderParam(\"Realm\")",
            "new RequestRealm(",
            "throwIfNotRealmActiveAndAccessible",
            "isRealmActiveAndAccessible");
    Set<String> resources = new TreeSet<>();
    try (Stream<Path> files = Files.list(WEB_SOURCES)) {
      for (Path f : files.filter(p -> p.toString().endsWith(".java")).sorted().toList()) {
        String file = f.getFileName().toString();
        if (file.equals("ViewStudioResource.java") || file.equals("RequestRealm.java")) {
          continue;
        }
        String code = code(f);
        for (String word : forbidden) {
          assertFalse(code.contains(word), file + " must not use " + word + " (the realm comes from Call)");
        }
        // Only the import map builder for checks that resolve specifiers may make a same-realm scope itself.
        if (!file.equals("ImportMaps.java")) {
          assertFalse(code.contains("RequestRealm.of("), file + " must not make a realm scope of its own");
        }
        if (code.contains("extends ViewStudioResource")) {
          resources.add(file.replace(".java", ""));
        }
      }
    }
    Set<String> listed = new TreeSet<>();
    ResourceContractTest.RESOURCES.forEach(c -> listed.add(c.getSimpleName()));
    assertEquals(listed, resources, "every resource class is in the endpoint table (and so in the behaviour test)");
  }
}
