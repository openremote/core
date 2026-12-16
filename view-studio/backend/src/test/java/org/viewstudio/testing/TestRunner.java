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

package org.viewstudio.testing;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import org.viewstudio.LimitsTest;
import org.viewstudio.ViewStudioServiceTest;
import org.viewstudio.api.ApiExceptionTest;
import org.viewstudio.api.JsonStorageTest;
import org.viewstudio.api.JsonTest;
import org.viewstudio.builtin.BuiltinWidgetsTest;
import org.viewstudio.db.DbTest;
import org.viewstudio.db.MigratorTest;
import org.viewstudio.i18n.LocalizationsTest;
import org.viewstudio.i18n.SystemTextsTest;
import org.viewstudio.packaging.BuiltinLibrariesTest;
import org.viewstudio.packaging.BundleTest;
import org.viewstudio.packaging.DependencyScannerTest;
import org.viewstudio.packaging.ExportPlannerTest;
import org.viewstudio.packaging.ImportPlannerTest;
import org.viewstudio.store.SqlRulesTest;
import org.viewstudio.validation.ContentValidatorTest;
import org.viewstudio.validation.ImportScannerTest;
import org.viewstudio.validation.LibraryFilesTest;
import org.viewstudio.validation.LocalizationValidatorTest;
import org.viewstudio.validation.ManifestValidatorTest;
import org.viewstudio.validation.MenuValidatorTest;
import org.viewstudio.validation.NamesTest;
import org.viewstudio.validation.ParametersValidatorTest;
import org.viewstudio.validation.StateValidatorTest;
import org.viewstudio.validation.ThemeValidatorTest;
import org.viewstudio.validation.ValueTypesTest;
import org.viewstudio.validation.VersionsTest;
import org.viewstudio.web.BoundedReadTest;
import org.viewstudio.web.DtoTest;
import org.viewstudio.web.EffectiveMenusTest;
import org.viewstudio.web.MenuResourceRulesTest;
import org.viewstudio.web.PresentationResourceRulesTest;
import org.viewstudio.web.HttpCachingTest;
import org.viewstudio.web.IdsTest;
import org.viewstudio.web.ImportMapsTest;
import org.viewstudio.web.LikePatternsTest;
import org.viewstudio.web.RequestRealmRuleTest;
import org.viewstudio.web.RequestRealmTest;
import org.viewstudio.web.ViewStudioResourceRealmTest;
import org.viewstudio.web.ViewStudioResourceTest;
import org.viewstudio.web.RequestFieldsTest;
import org.viewstudio.web.ResourceContractTest;
import org.viewstudio.web.RolesTest;
import org.viewstudio.web.WidgetCloneTest;
import org.viewstudio.web.WidgetPublishingTest;
import org.viewstudio.web.WidgetUsageTest;

/**
 * Dependency free test runner. Runs the public no-argument {@code void test*()} methods of the classes listed in
 * {@link #TEST_CLASSES} (no class path scanning), in name order, each on a new instance. Prints one line per test
 * and a summary; exits with 1 if any test fails or a test makes no assertion.
 */
public final class TestRunner {

  private static final List<Class<? extends TestCase>> TEST_CLASSES =
      List.of(
          ApiExceptionTest.class,
          JsonTest.class,
          LimitsTest.class,
          NamesTest.class,
          ValueTypesTest.class,
          ManifestValidatorTest.class,
          ContentValidatorTest.class,
          ParametersValidatorTest.class,
          ImportScannerTest.class,
          VersionsTest.class,
          LibraryFilesTest.class,
          MigratorTest.class,
          DbTest.class,
          ViewStudioServiceTest.class,
          JsonStorageTest.class,
          SqlRulesTest.class,
          IdsTest.class,
          HttpCachingTest.class,
          LikePatternsTest.class,
          RolesTest.class,
          BoundedReadTest.class,
          RequestFieldsTest.class,
          ImportMapsTest.class,
          WidgetPublishingTest.class,
          WidgetUsageTest.class,
          WidgetCloneTest.class,
          DtoTest.class,
          ViewStudioResourceTest.class,
          ViewStudioResourceRealmTest.class,
          RequestRealmTest.class,
          RequestRealmRuleTest.class,
          ResourceContractTest.class,
          BuiltinWidgetsTest.class,
          MenuValidatorTest.class,
          EffectiveMenusTest.class,
          MenuResourceRulesTest.class,
          LocalizationValidatorTest.class,
          ThemeValidatorTest.class,
          StateValidatorTest.class,
          LocalizationsTest.class,
          SystemTextsTest.class,
          PresentationResourceRulesTest.class,
          DependencyScannerTest.class,
          BundleTest.class,
          ExportPlannerTest.class,
          ImportPlannerTest.class,
          BuiltinLibrariesTest.class);

  private TestRunner() {}

  public static void main(String[] args) {
    int passed = 0;
    int assertions = 0;
    List<String> failures = new ArrayList<>();
    for (Class<? extends TestCase> type : TEST_CLASSES) {
      List<Method> methods = new ArrayList<>();
      for (Method m : type.getMethods()) {
        if (m.getName().startsWith("test")
            && m.getParameterCount() == 0
            && m.getReturnType() == void.class
            && !Modifier.isStatic(m.getModifiers())) {
          methods.add(m);
        }
      }
      methods.sort(Comparator.comparing(Method::getName));
      if (methods.isEmpty()) {
        failures.add(type.getSimpleName() + ": no test methods");
      }
      for (Method m : methods) {
        String name = type.getSimpleName() + "." + m.getName();
        try {
          TestCase instance = type.getDeclaredConstructor().newInstance();
          m.invoke(instance);
          int count = instance.assertionCount();
          if (count == 0) {
            failures.add(name + ": no assertion made");
            System.out.println("FAIL " + name + " (no assertion made)");
            continue;
          }
          assertions += count;
          passed++;
          System.out.println("PASS " + name + " (" + count + " assertions)");
        } catch (InvocationTargetException e) {
          Throwable cause = e.getCause();
          failures.add(name + ": " + cause);
          System.out.println("FAIL " + name + ": " + cause);
          if (!(cause instanceof TestCase.AssertionFailed)) {
            cause.printStackTrace(System.out);
          }
        } catch (ReflectiveOperationException e) {
          failures.add(name + ": cannot run: " + e);
          System.out.println("FAIL " + name + ": cannot run: " + e);
        }
      }
    }
    System.out.println();
    System.out.println(
        "Tests: " + (passed + failures.size()) + ", passed: " + passed + ", failed: " + failures.size()
            + ", assertions: " + assertions);
    if (!failures.isEmpty()) {
      System.out.println("Failures:");
      for (String f : failures) {
        System.out.println("  " + f);
      }
      System.exit(1);
    }
  }
}
