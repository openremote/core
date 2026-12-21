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
package org.openremote.model.asset;

import com.fasterxml.jackson.annotation.JsonCreator;
import io.swagger.v3.oas.annotations.media.Schema;
import java.util.List;
import java.util.Map;
import org.openremote.model.attribute.Attribute;
import org.openremote.model.attribute.AttributeMap;

/**
 * What importing a {@link ConfigurationTemplate} into an asset draft would do, for the user to
 * confirm or cancel. With a {@link #failure} nothing can be imported and there are no patched
 * attributes, but the other fields still hold what could be worked out, such as the skipped
 * attributes.
 */
@Schema(
    description =
        "Outcome of validating a configuration template against an asset draft, with the patched attributes to apply on confirmation.")
public class ConfigurationTemplateImportPreview {

  @Schema(description = "Why the document cannot be imported; absent when it can.")
  protected ConfigurationTemplateImportFailure failure;

  @Schema(description = "Where the document cannot be imported; absent when that is not known.")
  protected ConfigurationTemplateImportFailureLocation failureLocation;

  @Schema(description = "Attributes whose metadata will be replaced.")
  protected List<AttributeConfigurationSummary> importableAttributes;

  @Schema(
      description =
          "Optional attributes of the target asset type that the draft lacks, holding the imported metadata and no value, keyed by attribute name. The patched attributes do not hold them; add those that the asset should get.")
  protected Map<String, Attribute<?>> optionalAttributes;

  @Schema(
      description =
          "Optional attributes of the target asset type that the draft lacks, skipped because a constraint rejects them without a value.")
  protected List<AttributeConfigurationSummary> valueRequiredAttributes;

  @Schema(
      description =
          "Attributes skipped because the target asset does not have them and its asset type does not define them as optional.")
  protected List<AttributeConfigurationSummary> missingAttributes;

  @Schema(
      description =
          "Attributes skipped because the target attribute, or the optional attribute of the target asset type, has a different type.")
  protected List<AttributeConfigurationTypeMismatch> typeMismatches;

  @Schema(
      description =
          "Attributes skipped because they were added to the target asset rather than defined by its asset type.")
  protected List<AttributeConfigurationSummary> customAttributes;

  @Schema(
      description =
          "The submitted draft attributes with the metadata of every importable attribute replaced, keyed by attribute name.")
  protected AttributeMap patchedAttributes;

  @JsonCreator
  public ConfigurationTemplateImportPreview(
      ConfigurationTemplateImportFailure failure,
      ConfigurationTemplateImportFailureLocation failureLocation,
      List<AttributeConfigurationSummary> importableAttributes,
      Map<String, Attribute<?>> optionalAttributes,
      List<AttributeConfigurationSummary> valueRequiredAttributes,
      List<AttributeConfigurationSummary> missingAttributes,
      List<AttributeConfigurationTypeMismatch> typeMismatches,
      List<AttributeConfigurationSummary> customAttributes,
      AttributeMap patchedAttributes) {
    this.failure = failure;
    this.failureLocation = failureLocation;
    this.importableAttributes = importableAttributes;
    this.optionalAttributes = optionalAttributes;
    this.valueRequiredAttributes = valueRequiredAttributes;
    this.missingAttributes = missingAttributes;
    this.typeMismatches = typeMismatches;
    this.customAttributes = customAttributes;
    this.patchedAttributes = patchedAttributes;
  }

  public static ConfigurationTemplateImportPreview failed(
      ConfigurationTemplateImportFailure failure) {
    return failed(failure, null);
  }

  public static ConfigurationTemplateImportPreview failed(
      ConfigurationTemplateImportFailure failure,
      ConfigurationTemplateImportFailureLocation failureLocation) {
    return new ConfigurationTemplateImportPreview(
        failure,
        failureLocation,
        List.of(),
        Map.of(),
        List.of(),
        List.of(),
        List.of(),
        List.of(),
        null);
  }

  public ConfigurationTemplateImportFailure getFailure() {
    return failure;
  }

  public ConfigurationTemplateImportFailureLocation getFailureLocation() {
    return failureLocation;
  }

  public List<AttributeConfigurationSummary> getImportableAttributes() {
    return importableAttributes;
  }

  public Map<String, Attribute<?>> getOptionalAttributes() {
    return optionalAttributes;
  }

  public List<AttributeConfigurationSummary> getValueRequiredAttributes() {
    return valueRequiredAttributes;
  }

  public List<AttributeConfigurationSummary> getMissingAttributes() {
    return missingAttributes;
  }

  public List<AttributeConfigurationTypeMismatch> getTypeMismatches() {
    return typeMismatches;
  }

  public List<AttributeConfigurationSummary> getCustomAttributes() {
    return customAttributes;
  }

  public AttributeMap getPatchedAttributes() {
    return patchedAttributes;
  }
}
