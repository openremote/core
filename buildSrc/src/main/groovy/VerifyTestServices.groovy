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
import java.util.concurrent.TimeUnit

import org.gradle.api.DefaultTask
import org.gradle.api.GradleException
import org.gradle.api.tasks.TaskAction
import org.gradle.work.DisableCachingByDefault

@DisableCachingByDefault(because = 'Checks the current availability of external test services')
class VerifyTestServices extends DefaultTask {

  @TaskAction
  void verifyServices() {
    // Compose starts Keycloak once PostgreSQL is healthy, so this catches a stack that is not up, but not PostgreSQL stopped later.
    def host = System.getenv('OR_KEYCLOAK_HOST') ?: '127.0.0.1'
    def port = System.getenv('OR_KEYCLOAK_PORT') ?: '8081'
    def path = (System.getenv('OR_KEYCLOAK_PATH') ?: '/auth').replaceFirst('^/*', '/')
    def url = URI.create("http://${host}:${port}${path}/realms/master/.well-known/openid-configuration").toURL()
    def deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30)
    while (!isUp(url)) {
      if (System.nanoTime() > deadline) {
        throw new GradleException("Timed out after 30 seconds waiting for Keycloak at ${url}. Start the test services with `docker compose -f profile/dev-testing.yml -p openremote up -d --no-build`.")
      }
      sleep(500)
    }
  }

  private static boolean isUp(URL url) {
    try {
      def connection = (HttpURLConnection) url.openConnection()
      connection.connectTimeout = 500
      connection.readTimeout = 500
      try {
        return connection.responseCode == HttpURLConnection.HTTP_OK
      } finally {
        connection.disconnect()
      }
    } catch (IOException ignored) {
      return false
    }
  }
}
