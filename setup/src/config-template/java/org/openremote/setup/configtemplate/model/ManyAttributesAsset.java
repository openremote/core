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
package org.openremote.setup.configtemplate.model;

import jakarta.persistence.Entity;
import java.util.List;
import java.util.stream.IntStream;
import org.openremote.model.asset.Asset;
import org.openremote.model.asset.AssetDescriptor;
import org.openremote.model.value.AttributeDescriptor;
import org.openremote.model.value.ValueDescriptor;
import org.openremote.model.value.ValueType;

/**
 * Asset type with {@value #REQUIRED_COUNT} required and {@value #OPTIONAL_COUNT} optional
 * attributes, to try how configuration templates scale. {@link ConfigTemplateAssetModelProvider}
 * adds the attributes to the asset type, as the model only reads descriptors from single fields.
 */
@Entity
public class ManyAttributesAsset extends Asset<ManyAttributesAsset> {

  public static final int REQUIRED_COUNT = 100;
  public static final int OPTIONAL_COUNT = 900;

  // Taken in turn, so the attributes show several value types
  protected static final List<ValueDescriptor<?>> VALUE_TYPES =
      List.of(ValueType.NUMBER, ValueType.BOOLEAN, ValueType.TEXT, ValueType.POSITIVE_INTEGER);

  public static final List<AttributeDescriptor<?>> REQUIRED =
      descriptors("required", REQUIRED_COUNT, false);
  public static final List<AttributeDescriptor<?>> OPTIONAL =
      descriptors("optional", OPTIONAL_COUNT, true);

  public static final AssetDescriptor<ManyAttributesAsset> DESCRIPTOR =
      new AssetDescriptor<>("format-list-numbered", "8e24aa", ManyAttributesAsset.class);

  /** For use by hydrators (i.e. JPA/Jackson) */
  protected ManyAttributesAsset() {}

  public ManyAttributesAsset(String name) {
    super(name);
  }

  /** Descriptors named by prefix and number, e.g. optional001. */
  protected static List<AttributeDescriptor<?>> descriptors(
      String prefix, int count, boolean optional) {
    return IntStream.rangeClosed(1, count)
        .<AttributeDescriptor<?>>mapToObj(
            number ->
                new AttributeDescriptor<>(
                        String.format("%s%03d", prefix, number),
                        VALUE_TYPES.get(number % VALUE_TYPES.size()))
                    .withOptional(optional))
        .toList();
  }
}
