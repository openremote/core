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
import groovy.json.JsonParserType
import groovy.json.JsonSlurper

import org.gradle.api.services.BuildService
import org.gradle.api.services.BuildServiceParameters

/**
 * Each tsc -b or ts-loader process builds its own reference graph. For example, core can compile model while
 * model's own npmBuild runs tsc -b --force. Waiting for Java-to-TypeScript source generation does not coordinate
 * these later writes to JavaScript, declarations, and .tsbuildinfo files, so every compiler that can touch the same
 * outputs uses the same lock.
 */
abstract class TypeScriptOutputLock implements BuildService<BuildServiceParameters.None> {}

class TypeScriptProjects {

  /**
   * Returns the tsconfig.json of the project at target and of every project it references, transitively. This
   * includes projects without an npmBuild task.
   */
  static Set<File> collect(File target, Map<File, Set<File>> cache = [:]) {
    def configFile = (target.directory ? new File(target, 'tsconfig.json') : target).canonicalFile
    if (!configFile.exists()) {
      return [] as Set
    }
    if (!cache.containsKey(configFile)) {
      def projects = [configFile] as Set
      cache[configFile] = projects
      // Track the file read so reference changes invalidate the configuration cache.
      def config = new JsonSlurper().setType(JsonParserType.LAX).parseText(configFile.getText('UTF-8'))
      // The LAX parser can produce string entries for trailing commas in arrays.
      config.references?.findAll { it instanceof Map }?.each { reference ->
        projects.addAll(collect(new File(configFile.parentFile, reference.path), cache))
      }
    }
    cache[configFile]
  }
}
