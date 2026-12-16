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

import java.util.Optional;
import java.util.logging.Level;
import java.util.logging.Logger;
import org.viewstudio.api.ApiException;
import org.viewstudio.builtin.BuiltinWidgets;
import org.viewstudio.db.Db;
import org.viewstudio.db.Migrator;
import org.viewstudio.web.BuiltinResource;
import org.viewstudio.web.DependencyResource;
import org.viewstudio.web.ExportResource;
import org.viewstudio.web.ImportResource;
import org.viewstudio.web.ImportMapResource;
import org.viewstudio.web.InfoResource;
import org.viewstudio.web.LocalizationResource;
import org.viewstudio.web.MenuResource;
import org.viewstudio.web.StateResource;
import org.viewstudio.web.ThemeResource;
import org.viewstudio.web.UsageResource;
import org.viewstudio.web.WidgetLibraryResource;
import org.viewstudio.web.ViewResource;
import org.viewstudio.web.WidgetResource;
import org.openremote.container.persistence.PersistenceService;
import org.openremote.container.timer.TimerService;
import org.openremote.manager.security.ManagerIdentityService;
import org.openremote.manager.web.ManagerWebService;
import org.openremote.model.Container;
import org.openremote.model.ContainerService;

/**
 * Entry point of the View Studio extension, loaded by the Manager through {@link java.util.ServiceLoader}
 * ({@code META-INF/services/org.openremote.model.ContainerService}).
 *
 * <p>Failure policy (docs/architecture.md, "Security"): no failure of this extension may stop the Manager. {@link #init}
 * and {@link #start} catch every exception (and linkage error), log it at SEVERE with its cause and switch the
 * extension to "unavailable"; REST resources then answer 503 through {@link #requireAvailable()}. Only
 * {@link VirtualMachineError}s (for example out of memory) are rethrown.
 *
 * <p>Ordering (verified with javap on the 1.36.0 JARs): {@code org.openremote.container.Container} sorts all
 * services by {@code getPriority()} ascending, calls {@code init} on all of them in that order and then
 * {@code start} on all of them in the same order. This class keeps the default priority
 * {@code ContainerService.DEFAULT_PRIORITY} (1000), which is higher than {@code PersistenceService.PRIORITY}
 * (-2147483548), so {@link #start} runs after {@code PersistenceService.start} (database ready, Manager migrations
 * done); and lower than {@code ManagerWebService.PRIORITY} (2147482747), so the API singletons added in
 * {@link #init} are registered before the web service is initialised. Because {@code init} runs before any
 * {@code start}, the database is not touched in {@code init}.
 */
public final class ViewStudioService implements ContainerService {

  private static final Logger LOG = Logger.getLogger(ViewStudioService.class.getName());

  /** Extension name, as reported by {@code GET /info}. */
  public static final String NAME = "view-studio";

  /** Extension version, as reported by {@code GET /info}; also part of the JAR name. */
  public static final String VERSION = "0.1.0";

  /**
   * Availability of the extension. {@code reason} is the full reason for the log and for administrators;
   * {@code publicReason} is the short text sent to clients (no exception text). Immutable.
   */
  private record Status(boolean available, String reason, String publicReason, int schemaVersion) {}

  private volatile Status status =
      new Status(false, "View Studio is starting", "View Studio is starting", 0);

  private PersistenceService persistenceService;
  private ManagerWebService webService;
  private TimerService timerService;
  private ManagerIdentityService identityService;
  private Db db;
  private volatile BuiltinWidgets builtins;

  @Override
  public void init(Container container) {
    try {
      persistenceService = container.getService(PersistenceService.class);
      webService = container.getService(ManagerWebService.class);
      timerService = container.getService(TimerService.class);
      identityService = container.getService(ManagerIdentityService.class);
      db = new Db(persistenceService);
      // Reading the built-in definitions never throws; a broken definition is logged and left out.
      builtins = BuiltinWidgets.fromClasspath();
      registerResources(container);
      LOG.info("View Studio " + VERSION + " initialised");
    } catch (Throwable t) {
      fail("initialisation failed", t);
    }
  }

  /**
   * Registers the JAX-RS resources as API singletons under {@code /api/{realm}/}. Called from {@link #init} after
   * all fields are set; API singletons must be added during {@code init} (before {@code ManagerWebService} is
   * initialised). An exception thrown here makes the extension unavailable but does not stop the Manager. Until
   * {@link #start} has migrated the schema every resource answers 503 ({@link #requireAvailable()}).
   */
  private void registerResources(Container container) {
    webService.addApiSingleton(new InfoResource(this));
    webService.addApiSingleton(new WidgetResource(this));
    webService.addApiSingleton(new WidgetLibraryResource(this));
    webService.addApiSingleton(new ImportMapResource(this));
    webService.addApiSingleton(new ViewResource(this));
    webService.addApiSingleton(new BuiltinResource(this));
    webService.addApiSingleton(new MenuResource(this));
    webService.addApiSingleton(new LocalizationResource(this));
    webService.addApiSingleton(new ThemeResource(this));
    webService.addApiSingleton(new StateResource(this));
    webService.addApiSingleton(new DependencyResource(this));
    webService.addApiSingleton(new UsageResource(this));
    webService.addApiSingleton(new ExportResource(this));
    webService.addApiSingleton(new ImportResource(this));
  }

  @Override
  public void start(Container container) {
    if (db == null) {
      // init failed; the reason is already recorded and logged.
      return;
    }
    try {
      int version = new Migrator(db).migrate();
      status = new Status(true, null, null, version);
      LOG.info("View Studio " + VERSION + " started, schema version " + version);
    } catch (Throwable t) {
      fail("database migration failed", t);
    }
  }

  @Override
  public void stop(Container container) {
    if (status.available()) {
      status = new Status(false, "View Studio is stopped", "View Studio is stopped", status.schemaVersion());
    }
  }

  private void fail(String what, Throwable t) {
    if (t instanceof VirtualMachineError vme) {
      throw vme;
    }
    String publicReason = "View Studio is unavailable: " + what;
    String reason = publicReason + ": " + t;
    status = new Status(false, reason, publicReason, 0);
    LOG.log(Level.SEVERE, reason + ". The Manager continues without the View Studio API.", t);
  }

  /** True once the schema is migrated and the API may serve requests. */
  public boolean isAvailable() {
    return status.available();
  }

  /** Why the extension is unavailable, including the exception text; empty while available. Not for clients. */
  public Optional<String> getUnavailableReason() {
    Status s = status;
    return s.available() ? Optional.empty() : Optional.of(s.reason());
  }

  /**
   * Throws 503 {@code UNAVAILABLE} unless {@link #isAvailable()}; for the first line of every resource method. The
   * message names the failed step only (for example "database migration failed"), never exception text.
   */
  public void requireAvailable() {
    Status s = status;
    if (!s.available()) {
      throw ApiException.unavailable(s.publicReason());
    }
  }

  /** The schema version reached by the migrator (0 while not available). */
  public int getSchemaVersion() {
    return status.schemaVersion();
  }

  public Db getDb() {
    return db;
  }

  /** The built-in widget installer; null only if {@link #init} failed before loading it. */
  public BuiltinWidgets getBuiltins() {
    return builtins;
  }

  public PersistenceService getPersistenceService() {
    return persistenceService;
  }

  public ManagerWebService getWebService() {
    return webService;
  }

  public TimerService getTimerService() {
    return timerService;
  }

  public ManagerIdentityService getIdentityService() {
    return identityService;
  }
}
