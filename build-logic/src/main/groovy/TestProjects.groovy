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
/**
 * Finds the projects of each test suite in the file tree, as settings.gradle finds projects, so the
 * root lists them without reaching into other projects.
 */
class TestProjects {

  /** Backend projects with test sources, except the integration test project. */
  static List<String> unit(File rootDir) {
    projectDirs(rootDir).findAll {
      !(it.name in ['test', 'ui']) && new File(it, 'src/test').directory
    }.collect {
      ":${it.name}".toString()
    }
  }

  /** UI packages or applications under ui/{group} that have Playwright tests. */
  static List<String> ui(File rootDir, String group) {
    projectDirs(new File(rootDir, "ui/${group}")).findAll {
      hasPlaywrightTests(it)
    }.collect {
      ":ui:${group}:${it.name}".toString()
    }
  }

  static boolean hasPlaywrightTests(File projectDir) {
    new File(projectDir, 'playwright.config.ts').file
  }

  private static List<File> projectDirs(File parent) {
    (parent.listFiles() ?: [] as File[]).findAll {
      it.directory && new File(it, 'build.gradle').file && !new File(it, '.buildignore').exists()
    }.sort { it.name }
  }
}
