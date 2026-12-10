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
package org.openremote.agent.protocol.homeconnect;

import java.util.Optional;
import org.openremote.model.Constants;

/**
 * Maps Home Connect keys and values to OpenRemote attribute names and values.
 *
 * <p>A Home Connect key looks like {@code BSH.Common.Status.OperationState}: a namespace, a
 * category segment and a name. The attribute name is the part after the category in lowerCamelCase
 * ({@code operationState}), so asset descriptors only need to follow that rule to match a key.
 */
public final class HomeConnectKeys {

  public enum Category {
    STATUS("Status"),
    SETTING("Setting"),
    OPTION("Option"),
    ROOT("Root"),
    EVENT("Event"),
    COMMAND("Command");

    private final String segment;

    Category(String segment) {
      this.segment = segment;
    }
  }

  public static final String ACTIVE_PROGRAM = "BSH.Common.Root.ActiveProgram";
  public static final String SELECTED_PROGRAM = "BSH.Common.Root.SelectedProgram";

  /**
   * Not a real Home Connect command: stopping a program is {@code DELETE programs/active}. Using a
   * command-shaped key lets the stop button share the command write path and naming rule.
   */
  public static final String STOP_PROGRAM = "BSH.Common.Command.StopProgram";

  private static final String ENUM_TYPE_SEGMENT = ".EnumType.";

  private HomeConnectKeys() {}

  public static Optional<Category> getCategory(String key) {
    String[] segments = key.split("\\.");
    for (String segment : segments) {
      for (Category category : Category.values()) {
        if (category.segment.equals(segment)) {
          return Optional.of(category);
        }
      }
    }
    return Optional.empty();
  }

  /**
   * Returns the attribute name for a key, e.g. {@code
   * Refrigeration.Common.Setting.BottleCooler.SetpointTemperature} becomes {@code
   * bottleCoolerSetpointTemperature}. Keys without a known category use their last segment.
   */
  public static String getAttributeName(String key) {
    String[] segments = key.split("\\.");
    int start = segments.length - 1;
    for (int i = 0; i < segments.length - 1; i++) {
      String segment = segments[i];
      if (getCategory(segment).isPresent()) {
        start = i + 1;
        break;
      }
    }
    StringBuilder name = new StringBuilder();
    for (int i = start; i < segments.length; i++) {
      name.append(segments[i]);
    }
    return Character.toLowerCase(name.charAt(0)) + name.substring(1);
  }

  /**
   * Shortens enum values to their last segment ({@code BSH.Common.EnumType.OperationState.Run}
   * becomes {@code Run}); other values are returned unchanged.
   */
  public static Object toAttributeValue(Object value) {
    if (isEnumValue(value)) {
      String text = (String) value;
      return text.substring(text.lastIndexOf('.') + 1);
    }
    return value;
  }

  /** Returns the enum type prefix of a value including the trailing dot, if it is an enum value. */
  public static Optional<String> getEnumPrefix(Object value) {
    if (isEnumValue(value)) {
      String text = (String) value;
      return Optional.of(text.substring(0, text.lastIndexOf('.') + 1));
    }
    return Optional.empty();
  }

  /** Maps a Home Connect unit to an OpenRemote unit; unknown units are dropped. */
  public static Optional<String[]> toUnits(String unit) {
    if (unit == null) {
      return Optional.empty();
    }
    return switch (unit) {
      case "seconds" -> Optional.of(new String[] {Constants.UNITS_SECOND});
      case "%" -> Optional.of(new String[] {Constants.UNITS_PERCENTAGE});
      case "°C" -> Optional.of(new String[] {Constants.UNITS_CELSIUS});
      case "°F" -> Optional.of(new String[] {Constants.UNITS_FAHRENHEIT});
      default -> Optional.empty();
    };
  }

  private static boolean isEnumValue(Object value) {
    return value instanceof String text && text.contains(ENUM_TYPE_SEGMENT);
  }
}
