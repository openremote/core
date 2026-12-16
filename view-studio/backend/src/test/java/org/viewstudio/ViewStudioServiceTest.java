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

package org.viewstudio;

import io.micrometer.core.instrument.MeterRegistry;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ScheduledExecutorService;
import org.viewstudio.api.ApiException;
import org.viewstudio.testing.TestCase;
import org.openremote.container.persistence.PersistenceService;
import org.openremote.manager.web.ManagerWebService;
import org.openremote.model.Container;
import org.openremote.model.ContainerService;

public class ViewStudioServiceTest extends TestCase {

  /** A container in which no service can be found, as when the extension runs in an incompatible Manager. */
  private static final class EmptyContainer implements Container {
    @Override
    public boolean isDevMode() {
      return false;
    }

    @Override
    public Map<String, String> getConfig() {
      return Map.of();
    }

    @Override
    public ContainerService[] getServices() {
      return new ContainerService[0];
    }

    @Override
    public ScheduledExecutorService getScheduledExecutor() {
      return null;
    }

    @Override
    public ExecutorService getExecutor() {
      return null;
    }

    @Override
    public <T extends ContainerService> Collection<T> getServices(Class<T> type) {
      return List.of();
    }

    @Override
    public <T extends ContainerService> T getService(Class<T> type) {
      throw new IllegalStateException("Missing required service: " + type.getName());
    }

    @Override
    public <T extends ContainerService> boolean hasService(Class<T> type) {
      return false;
    }

    @Override
    public MeterRegistry getMeterRegistry() {
      return null;
    }
  }

  public void testPriorityPlacesStartAfterPersistenceAndInitBeforeWeb() {
    ViewStudioService s = new ViewStudioService();
    assertEquals(ContainerService.DEFAULT_PRIORITY, s.getPriority(), "default priority kept");
    assertTrue(s.getPriority() > PersistenceService.PRIORITY, "after PersistenceService (ascending order)");
    assertTrue(s.getPriority() < ManagerWebService.PRIORITY, "before ManagerWebService");
  }

  public void testNotAvailableBeforeStart() {
    ViewStudioService s = new ViewStudioService();
    assertFalse(s.isAvailable(), "not available before start");
    ApiException e = assertApiError(503, s::requireAvailable, "503 while starting");
    assertEquals("UNAVAILABLE", e.getCode(), "code");
  }

  public void testInitFailureDoesNotThrowAndDisablesTheApi() {
    ViewStudioService s = new ViewStudioService();
    Container c = new EmptyContainer();
    // Neither init nor start may throw: a failing extension must not stop the Manager.
    s.init(c);
    s.start(c);
    s.stop(c);
    assertFalse(s.isAvailable(), "unavailable after failed init");
    String reason = s.getUnavailableReason().orElseThrow();
    assertTrue(reason.contains("initialisation failed"), "reason names the step: " + reason);
    assertTrue(reason.contains("Missing required service"), "reason keeps the cause: " + reason);
    ApiException e = assertApiError(503, s::requireAvailable, "503 after failed init");
    assertFalse(e.getMessage().contains("Missing required service"), "client message has no exception text");
    assertEquals(0, s.getSchemaVersion(), "no schema version");
  }
}
