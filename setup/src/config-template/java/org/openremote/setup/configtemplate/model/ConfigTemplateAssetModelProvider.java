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

import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import org.openremote.model.AssetModelProvider;
import org.openremote.model.value.AttributeDescriptor;

/**
 * Adds the asset types of this source set to the asset model, and the attributes of {@link
 * ManyAttributesAsset} to its asset type.
 */
public class ConfigTemplateAssetModelProvider implements AssetModelProvider {

  @Override
  public boolean useAutoScan() {
    return true;
  }

  @Override
  public Map<String, Collection<AttributeDescriptor<?>>> getAttributeDescriptors() {
    List<AttributeDescriptor<?>> descriptors = new ArrayList<>(ManyAttributesAsset.REQUIRED);
    descriptors.addAll(ManyAttributesAsset.OPTIONAL);
    return Map.of(ManyAttributesAsset.class.getSimpleName(), descriptors);
  }
}
