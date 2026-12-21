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
package org.openremote.model.util

import org.openremote.model.asset.ConfigurationTemplate
import org.openremote.model.asset.ConfigurationTemplateImportPreview
import org.openremote.model.asset.impl.RoomAsset
import org.openremote.model.asset.impl.ThingAsset
import org.openremote.model.asset.impl.WeatherAsset
import org.openremote.model.attribute.Attribute
import org.openremote.model.attribute.MetaItem
import org.openremote.model.value.MetaItemType
import org.openremote.model.value.ValueConstraint
import org.openremote.model.value.ValueDescriptor
import org.openremote.model.value.ValueType
import spock.lang.Specification

import static org.openremote.model.asset.ConfigurationTemplateImportFailure.*

class ConfigurationTemplateUtilTest extends Specification {

  def setupSpec() {
    ValueUtil.initialise(null)
  }

  /** A weather asset holding only the given attributes, so a test sees no attributes it did not add. */
  static def weatherAsset(Map<String, Attribute<?>> attributes = [:]) {
    def asset = new WeatherAsset("Test Weather")
    asset.getAttributes().clear()
    attributes.each { name, attribute -> asset.getAttributes().put(name, attribute) }
    return asset
  }

  static def attribute(String name, ValueDescriptor type, Map<String, Object> meta = null) {
    def attribute = new Attribute<>(name, type)
    meta?.each { metaName, value -> attribute.addMeta(new MetaItem<>(metaName, null, value)) }
    return attribute
  }

  static String document(String assetType = ThingAsset.DESCRIPTOR.name, Map<String, String> entries = [:], Integer version = 1) {
    def attributes = entries.collect { name, entry -> "\"${name}\": ${entry}" }.join(",")
    def fields = []
    if (version != null) {
      fields.add("\"version\": ${version}")
    }
    if (assetType != null) {
      fields.add("\"assetType\": \"${assetType}\"")
    }
    fields.add("\"attributes\": {${attributes}}")
    return "{${fields.join(",")}}"
  }

  static String forecastEntry(String pastCount) {
    return """{"type": "number", "meta": {"forecast": {"type": "wea", "pastPeriod": "P1D", "pastCount": ${pastCount}, "forecastPeriod": "PT1H", "forecastCount": 1}}}"""
  }

  def "export holds the type and metadata of attributes that have metadata"() {
    given: "an asset with configured and unconfigured attributes"
    def asset = weatherAsset([
      temperature: attribute("temperature", ValueType.NUMBER, [(MetaItemType.LABEL.name): "Temperature", unknownMetaItem: [nested: 1]]),
      rainfall : attribute("rainfall", ValueType.POSITIVE_NUMBER)
    ])

    when: "the configuration is exported"
    def exported = ConfigurationTemplateUtil.export(asset, null)

    then: "the document is of the supported version and holds the asset type"
    exported.version == ConfigurationTemplate.CURRENT_VERSION
    exported.assetType == WeatherAsset.DESCRIPTOR.name

    and: "only the attribute with metadata is held, with its type and its metadata as stored"
    exported.attributes.keySet() == ["temperature"] as Set
    exported.attributes.temperature.type == ValueType.NUMBER.name
    exported.attributes.temperature.getMetaValue(MetaItemType.LABEL).orElse(null) == "Temperature"
    exported.attributes.temperature.meta.getValue("unknownMetaItem", Map).orElse(null) == [nested: 1]
  }

  def "export limited to a selection holds only the selected attributes"() {
    given: "an asset with two configured attributes"
    def asset = weatherAsset([
      temperature: attribute("temperature", ValueType.NUMBER, [(MetaItemType.LABEL.name): "Temperature"]),
      humidity : attribute("humidity", ValueType.POSITIVE_INTEGER, [(MetaItemType.LABEL.name): "Humidity"])
    ])

    expect: "the selection is exported"
    ConfigurationTemplateUtil.export(asset, ["humidity"]).attributes.keySet() == ["humidity"] as Set
  }

  def "export leaves out attributes that the asset type does not define"() {
    given: "an asset with a configured attribute of its type and a configured attribute of its own"
    def asset = weatherAsset([
      temperature : attribute("temperature", ValueType.NUMBER, [(MetaItemType.LABEL.name): "Temperature"]),
      serialNumber: attribute("serialNumber", ValueType.TEXT, [(MetaItemType.LABEL.name): "Serial number"])
    ])

    expect: "only the attribute of the asset type is exported, also when the other one is selected"
    ConfigurationTemplateUtil.export(asset, null).attributes.keySet() == ["temperature"] as Set
    ConfigurationTemplateUtil.export(asset, ["serialNumber"]).attributes.isEmpty()
  }

  def "a document that cannot be read is rejected with #failure"() {
    given: "an asset with a configured attribute"
    def asset = weatherAsset([temperature: attribute("temperature", ValueType.NUMBER, [(MetaItemType.LABEL.name): "Temperature"])])

    expect: "the import is rejected"
    ConfigurationTemplateUtil.preview(asset, documentText).failure == failure

    where:
    failure | documentText
    INVALID_JSON | "not json at all"
    INVALID_JSON | "[]"
    INVALID_JSON | null
    MISSING_REQUIRED_FIELD | document(ThingAsset.DESCRIPTOR.name, [temperature: '{"type": "number", "meta": {}}'], null)
    MISSING_REQUIRED_FIELD | document(null, [temperature: '{"type": "number", "meta": {}}'])
    MISSING_REQUIRED_FIELD | '{"version": 1, "assetType": "ThingAsset"}'
    UNSUPPORTED_VERSION | document(ThingAsset.DESCRIPTOR.name, [temperature: '{"type": "number", "meta": {}}'], 2)
    UNSUPPORTED_VERSION | document(ThingAsset.DESCRIPTOR.name, [temperature: '{"type": "number", "meta": {}}'], 0)
    MALFORMED_ATTRIBUTE_ENTRY | '{"version": 1, "assetType": "ThingAsset", "attributes": 5}'
    MALFORMED_ATTRIBUTE_ENTRY | document(ThingAsset.DESCRIPTOR.name, [temperature: '5'])
    MALFORMED_ATTRIBUTE_ENTRY | document(ThingAsset.DESCRIPTOR.name, [temperature: '{"meta": {}}'])
    MALFORMED_ATTRIBUTE_ENTRY | document(ThingAsset.DESCRIPTOR.name, [temperature: '{"type": "number"}'])
    MALFORMED_ATTRIBUTE_ENTRY | document(ThingAsset.DESCRIPTOR.name, [temperature: '{"type": "number", "meta": 5}'])
    INVALID_META_ITEM | document(ThingAsset.DESCRIPTOR.name, [temperature: '{"type": "number", "meta": {"readOnly": {"not": "a boolean"}}}'])
    INVALID_META_ITEM | document(ThingAsset.DESCRIPTOR.name, [temperature: '{"type": "number", "meta": {"constraints": [{"type": "noSuchConstraint"}]}}'])
    INVALID_META_ITEM | document(ThingAsset.DESCRIPTOR.name, [temperature: '{"type": "number", "meta": {"agentLink": {"type": "NoSuchAgentLink", "id": "agentId"}}}'])
    INVALID_META_ITEM | document(ThingAsset.DESCRIPTOR.name, [temperature: forecastEntry("0")])
    INVALID_META_ITEM | document(ThingAsset.DESCRIPTOR.name, [temperature: '{"type": "number", "meta": {"my-item": 1}}'])
    NO_IMPORTABLE_ATTRIBUTES | document(ThingAsset.DESCRIPTOR.name, [:])
  }

  def "a document whose constraints the current value breaks is rejected"() {
    given: "an asset whose attribute holds a value"
    def asset = weatherAsset([temperature: attribute("temperature", ValueType.NUMBER, [(MetaItemType.LABEL.name): "Temperature"])])
    asset.getAttributes().get("temperature").get().setValue(21.5d)

    when: "a document holding a minimum above that value is previewed"
    def preview = ConfigurationTemplateUtil.preview(asset, document(ThingAsset.DESCRIPTOR.name, [
      temperature: '{"type": "number", "meta": {"constraints": [{"type": "min", "min": 30}]}}'
    ]))

    then: "the import is rejected for that attribute, as saving the asset would fail"
    preview.failure == VALUE_VIOLATES_CONSTRAINTS
    preview.failureLocation.attribute == "temperature"
    preview.failureLocation.metaItem == null
    preview.patchedAttributes == null
  }

  def "a value that already breaks its constraints does not reject an import that keeps them"() {
    given: "an asset whose attribute value already breaks its minimum"
    def asset = weatherAsset([temperature: attribute("temperature", ValueType.NUMBER, [(MetaItemType.CONSTRAINTS.name): [new ValueConstraint.Min(30)] as ValueConstraint[]])])
    asset.getAttributes().get("temperature").get().setValue(21.5d)

    when: "a document holding the same minimum and a label is previewed"
    def preview = ConfigurationTemplateUtil.preview(asset, document(ThingAsset.DESCRIPTOR.name, [
      temperature: '{"type": "number", "meta": {"label": "Imported", "constraints": [{"type": "min", "min": 30}]}}'
    ]))

    then: "the import is not rejected, as the violation is not the document's"
    preview.failure == null
    preview.importableAttributes*.name == ["temperature"]
  }

  def "a rejected document names where it fails: #attribute, #metaItem, #parameter"() {
    given: "an asset with a configured attribute"
    def asset = weatherAsset([temperature: attribute("temperature", ValueType.NUMBER, [(MetaItemType.LABEL.name): "Temperature"])])

    when: "the document is previewed"
    def location = ConfigurationTemplateUtil.preview(asset, documentText).failureLocation

    then: "the location holds the attribute, metadata item and parameter as far as they apply"
    location.attribute == attribute
    location.metaItem == metaItem
    location.parameter == parameter

    where:
    documentText | attribute | metaItem | parameter
    document(ThingAsset.DESCRIPTOR.name, [:], null) | null | null | "version"
    '{"version": 1, "assetType": 5, "attributes": {}}' | null | null | "assetType"
    '{"version": 1, "assetType": "ThingAsset", "attributes": 5}' | null | null | "attributes"
    document(ThingAsset.DESCRIPTOR.name, [temperature: '5']) | "temperature" | null | null
    document(ThingAsset.DESCRIPTOR.name, [temperature: '{"meta": {}}']) | "temperature" | null | "type"
    document(ThingAsset.DESCRIPTOR.name, [temperature: '{"type": "number", "meta": 5}']) | "temperature" | null | "meta"
    document(ThingAsset.DESCRIPTOR.name, [temperature: '{"type": "number", "meta": {"readOnly": {"not": "a boolean"}}}']) | "temperature" | "readOnly" | null
    document(ThingAsset.DESCRIPTOR.name, [temperature: '{"type": "number", "meta": {"constraints": [{"type": "noSuchConstraint"}]}}']) | "temperature" | "constraints" | "[0]"
    document(ThingAsset.DESCRIPTOR.name, [temperature: '{"type": "number", "meta": {"agentLink": {"type": "NoSuchAgentLink", "id": "agentId"}}}']) | "temperature" | "agentLink" | "type"
    document(ThingAsset.DESCRIPTOR.name, [temperature: forecastEntry('"many"')]) | "temperature" | "forecast" | "pastCount"
    document(ThingAsset.DESCRIPTOR.name, [temperature: forecastEntry("0")]) | "temperature" | "forecast" | "pastCount"
    document(ThingAsset.DESCRIPTOR.name, [temperature: '{"type": "number", "meta": {"my-item": 1}}']) | "temperature" | "my-item" | null
  }

  def "a document rejected as a whole has no location"() {
    expect: "the rejection holds no location"
    ConfigurationTemplateUtil.preview(weatherAsset(), documentText).failureLocation == null

    where:
    documentText << ["not json at all", "[]", document(ThingAsset.DESCRIPTOR.name, [:], 2)]
  }

  def "export leaves out metadata that grants access or links attributes"() {
    given: "an asset whose attributes hold access and attribute link metadata"
    def asset = weatherAsset([
      temperature: attribute("temperature", ValueType.NUMBER, [(MetaItemType.LABEL.name): "Temperature", (MetaItemType.ACCESS_PUBLIC_WRITE.name): true]),
      rainfall : attribute("rainfall", ValueType.POSITIVE_NUMBER, [(MetaItemType.ACCESS_RESTRICTED_READ.name): true, (MetaItemType.ATTRIBUTE_LINKS.name): []])
    ])

    when: "the configuration is exported"
    def exported = ConfigurationTemplateUtil.export(asset, null)

    then: "that metadata is left out"
    exported.attributes.temperature.meta.keySet() == [MetaItemType.LABEL.name] as Set

    and: "an attribute holding no other metadata is left out entirely"
    exported.attributes.keySet() == ["temperature"] as Set
  }

  def "import keeps the access and attribute link metadata of the asset and ignores that of the document"() {
    given: "an asset whose attribute is publicly readable"
    def asset = weatherAsset([temperature: attribute("temperature", ValueType.NUMBER, [(MetaItemType.LABEL.name): "Temperature", (MetaItemType.ACCESS_PUBLIC_READ.name): true])])

    when: "a document granting public write access is previewed"
    def preview = ConfigurationTemplateUtil.preview(asset, document(ThingAsset.DESCRIPTOR.name, [
      temperature: '{"type": "number", "meta": {"label": "Imported", "accessPublicWrite": true, "attributeLinks": []}}'
    ]))

    then: "the other metadata is imported"
    def meta = preview.patchedAttributes.get("temperature").get().meta
    meta.getValue(MetaItemType.LABEL).orElse(null) == "Imported"

    and: "the access and attribute link metadata of the document is ignored and that of the asset kept"
    !meta.has(MetaItemType.ACCESS_PUBLIC_WRITE)
    !meta.has(MetaItemType.ATTRIBUTE_LINKS)
    meta.getValue(MetaItemType.ACCESS_PUBLIC_READ).orElse(false)
  }

  def "an attribute missing on the target asset is skipped and reported"() {
    given: "an asset without the imported attribute"
    def asset = weatherAsset([temperature: attribute("temperature", ValueType.NUMBER, [(MetaItemType.LABEL.name): "Temperature"])])

    when: "a document holding a known and an unknown attribute is previewed"
    def preview = ConfigurationTemplateUtil.preview(asset, document(ThingAsset.DESCRIPTOR.name, [
      temperature: '{"type": "number", "meta": {"label": "Imported"}}',
      humidity : '{"type": "number", "meta": {"label": "Imported"}}'
    ]))

    then: "the unknown attribute is reported as missing and is not patched"
    preview.failure == null
    preview.missingAttributes*.name == ["humidity"]
    preview.importableAttributes*.name == ["temperature"]
    !preview.patchedAttributes.has("humidity")
  }

  def "an optional attribute that the asset lacks is offered with the imported metadata"() {
    given: "a weather asset without its optional atmospheric pressure"
    def asset = weatherAsset([temperature: attribute("temperature", ValueType.NUMBER, [(MetaItemType.LABEL.name): "Temperature"])])

    when: "a document holding the temperature and the atmospheric pressure is previewed"
    def preview = ConfigurationTemplateUtil.preview(asset, document(WeatherAsset.DESCRIPTOR.name, [
      temperature : '{"type": "number", "meta": {"label": "Imported"}}',
      atmosphericPressure: '{"type": "positiveNumber", "meta": {"label": "Pressure", "accessPublicWrite": true}}'
    ]))

    then: "the atmospheric pressure is reported as optional rather than missing"
    preview.failure == null
    preview.importableAttributes*.name == ["temperature"]
    preview.optionalAttributes.keySet() == ["atmosphericPressure"] as Set
    !preview.missingAttributes

    and: "it has the type of the asset type and no value"
    def offered = preview.optionalAttributes.atmosphericPressure
    offered.type == ValueType.POSITIVE_NUMBER
    offered.value.isEmpty()

    and: "the imported metadata replaces that of the asset type, without the access metadata of the document"
    offered.meta.keySet() == [MetaItemType.LABEL.name] as Set

    and: "adding it is up to the client"
    !preview.patchedAttributes.has("atmosphericPressure")
    !asset.hasAttribute("atmosphericPressure")

    and: "it survives the JSON that the client gets"
    def received = ValueUtil.JSON.readValue(ValueUtil.JSON.writeValueAsString(preview), ConfigurationTemplateImportPreview)
    received.optionalAttributes.atmosphericPressure == offered
  }

  def "a document holding only optional attributes that the asset lacks can be imported"() {
    given: "an asset without its optional model"
    def asset = weatherAsset()

    when: "a document holding the model is previewed"
    def preview = ConfigurationTemplateUtil.preview(asset, document(WeatherAsset.DESCRIPTOR.name, [
      model: '{"type": "text", "meta": {"label": "Model number"}}'
    ]))

    then: "the model is offered, although no attribute of the asset matches"
    preview.failure == null
    !preview.importableAttributes
    preview.optionalAttributes.model.getMetaValue(MetaItemType.LABEL).orElse(null) == "Model number"
  }

  def "an optional attribute of another type is skipped and reported as a type mismatch"() {
    given: "a weather asset without its optional atmospheric pressure"
    def asset = weatherAsset([temperature: attribute("temperature", ValueType.NUMBER, [(MetaItemType.LABEL.name): "Temperature"])])

    when: "a document holding the atmospheric pressure as a number is previewed"
    def preview = ConfigurationTemplateUtil.preview(asset, document(WeatherAsset.DESCRIPTOR.name, [
      temperature : '{"type": "number", "meta": {"label": "Imported"}}',
      atmosphericPressure: '{"type": "number", "meta": {"label": "Pressure"}}'
    ]))

    then: "the mismatch with the type of the asset type is reported and the attribute is not offered"
    preview.typeMismatches*.name == ["atmosphericPressure"]
    preview.typeMismatches*.importedType == [ValueType.NUMBER.name]
    preview.typeMismatches*.targetType == [ValueType.POSITIVE_NUMBER.name]
    !preview.optionalAttributes
  }

  def "an optional attribute that a #constraint constraint rejects without a value is skipped on its own"() {
    given: "a weather asset without its optional manufacturer and model"
    def asset = weatherAsset([temperature: attribute("temperature", ValueType.NUMBER, [(MetaItemType.LABEL.name): "Temperature"])])

    when: "a document holding the temperature, the manufacturer and a constrained model is previewed"
    def preview = ConfigurationTemplateUtil.preview(asset, document(WeatherAsset.DESCRIPTOR.name, [
      temperature : '{"type": "number", "meta": {"label": "Imported"}}',
      manufacturer: '{"type": "text", "meta": {"label": "Brand"}}',
      model       : """{"type": "text", "meta": {"constraints": [{"type": "${constraint}"}]}}"""
    ]))

    then: "the model is reported as needing a value, and the others can still be imported"
    preview.failure == null
    preview.valueRequiredAttributes*.name == ["model"]
    preview.importableAttributes*.name == ["temperature"]
    preview.optionalAttributes.keySet() == ["manufacturer"] as Set

    where:
    constraint << ["notNull", "notBlank", "notEmpty"]
  }

  def "a document holding only optional attributes that need a value is rejected"() {
    given: "an asset without its optional model"
    def asset = weatherAsset()

    when: "a document requiring the model to hold text is previewed"
    def preview = ConfigurationTemplateUtil.preview(asset, document(WeatherAsset.DESCRIPTOR.name, [
      model: '{"type": "text", "meta": {"constraints": [{"type": "notBlank"}]}}'
    ]))

    then: "nothing can be imported, and the model is reported as needing a value"
    preview.failure == NO_IMPORTABLE_ATTRIBUTES
    preview.valueRequiredAttributes*.name == ["model"]
    preview.patchedAttributes == null
  }

  def "an attribute that the asset type does not define is skipped and reported as custom"() {
    given: "an asset holding an attribute of its type and one added to the asset alone"
    def asset = weatherAsset([
      temperature : attribute("temperature", ValueType.NUMBER, [(MetaItemType.LABEL.name): "Temperature"]),
      serialNumber: attribute("serialNumber", ValueType.TEXT)
    ])

    when: "a document holding both is previewed"
    def preview = ConfigurationTemplateUtil.preview(asset, document(WeatherAsset.DESCRIPTOR.name, [
      temperature : '{"type": "number", "meta": {"label": "Imported"}}',
      serialNumber: '{"type": "text", "meta": {"label": "Imported"}}'
    ]))

    then: "only the attribute of the asset type is importable and the other one is reported as custom"
    preview.failure == null
    preview.importableAttributes*.name == ["temperature"]
    preview.customAttributes*.name == ["serialNumber"]
    !preview.missingAttributes
    !preview.typeMismatches

    and: "the custom attribute keeps its metadata"
    !preview.patchedAttributes.get("serialNumber").get().hasMeta(MetaItemType.LABEL)
  }

  def "a document holding only custom attributes of the asset is rejected"() {
    given: "an asset holding an attribute added to the asset alone"
    def asset = weatherAsset([serialNumber: attribute("serialNumber", ValueType.TEXT)])

    when: "a document holding that attribute is previewed"
    def preview = ConfigurationTemplateUtil.preview(asset, document(WeatherAsset.DESCRIPTOR.name, [
      serialNumber: '{"type": "text", "meta": {"label": "Imported"}}'
    ]))

    then: "nothing can be imported, with the custom attribute reported"
    preview.failure == NO_IMPORTABLE_ATTRIBUTES
    preview.customAttributes*.name == ["serialNumber"]
  }

  def "an attribute whose type differs is skipped and reported"() {
    given: "an asset holding the imported attribute as text"
    def asset = weatherAsset([temperature: attribute("temperature", ValueType.TEXT, [(MetaItemType.LABEL.name): "Temperature"])])

    when: "a document holding the attribute as a number is previewed"
    def preview = ConfigurationTemplateUtil.preview(asset, document(ThingAsset.DESCRIPTOR.name, [
      temperature: '{"type": "number", "meta": {"label": "Imported"}}'
    ]))

    then: "nothing can be imported, with the mismatch reported"
    preview.failure == NO_IMPORTABLE_ATTRIBUTES
    preview.typeMismatches*.name == ["temperature"]
    preview.typeMismatches*.importedType == [ValueType.NUMBER.name]
    preview.typeMismatches*.targetType == [ValueType.TEXT.name]
  }

  def "type comparison is case sensitive"() {
    given: "an asset holding a number attribute"
    def asset = weatherAsset([temperature: attribute("temperature", ValueType.NUMBER, [(MetaItemType.LABEL.name): "Temperature"])])

    when: "a document spelling the same type differently is previewed"
    def preview = ConfigurationTemplateUtil.preview(asset, document(ThingAsset.DESCRIPTOR.name, [
      temperature: '{"type": "Number", "meta": {"label": "Imported"}}',
      humidity : '{"type": "number", "meta": {"label": "Imported"}}'
    ]))

    then: "the differently spelled type is a mismatch rather than a match"
    preview.typeMismatches*.name == ["temperature"]
    preview.typeMismatches*.importedType == ["Number"]
    preview.typeMismatches*.targetType == [ValueType.NUMBER.name]
  }

  def "a document exported from another asset type can still be imported"() {
    given: "a thing asset holding a configured attribute"
    def asset = weatherAsset([temperature: attribute("temperature", ValueType.NUMBER, [(MetaItemType.LABEL.name): "Temperature"])])

    when: "a document exported from a room asset is previewed"
    def preview = ConfigurationTemplateUtil.preview(asset, document(RoomAsset.DESCRIPTOR.name, [
      temperature: '{"type": "number", "meta": {"label": "Imported"}}'
    ]))

    then: "the attribute is importable"
    preview.failure == null
    preview.importableAttributes*.name == ["temperature"]
  }

  def "the metadata of an importable attribute is replaced as a whole"() {
    given: "an asset whose attribute holds metadata that the document does not"
    def asset = weatherAsset([
      temperature: attribute("temperature", ValueType.NUMBER, [(MetaItemType.LABEL.name): "Temperature", (MetaItemType.READ_ONLY.name): true]),
      notes : attribute("notes", ValueType.TEXT)
    ])
    asset.getAttributes().get("temperature").get().setValue(21.5d)

    when: "a document holding other metadata for that attribute is previewed"
    def preview = ConfigurationTemplateUtil.preview(asset, document(ThingAsset.DESCRIPTOR.name, [
      temperature: '{"type": "number", "meta": {"unitType": ["celsius"]}}',
      notes : '{"type": "text", "meta": {"label": "Notes"}}'
    ]))

    then: "the imported metadata replaces the existing metadata entirely"
    def patchedTemperature = preview.patchedAttributes.get("temperature").get()
    patchedTemperature.meta.getValue("unitType", List).orElse(null) == ["celsius"]
    !patchedTemperature.hasMeta(MetaItemType.LABEL)
    !patchedTemperature.hasMeta(MetaItemType.READ_ONLY)

    and: "an attribute without metadata gets the imported metadata added"
    preview.patchedAttributes.get("notes").get().getMetaValue(MetaItemType.LABEL).orElse(null) == "Notes"

    and: "the type and the value of the attribute are untouched"
    patchedTemperature.type == ValueType.NUMBER
    patchedTemperature.value.orElse(null) == 21.5d

    and: "the asset itself is not modified"
    asset.getAttributes().get("temperature").get().getMeta().has(MetaItemType.LABEL.name)
    !asset.getAttributes().get("notes").get().getMeta().has("label")
  }

  def "an internal name field within an entry is ignored"() {
    given: "an asset holding a configured attribute"
    def asset = weatherAsset([temperature: attribute("temperature", ValueType.NUMBER, [(MetaItemType.LABEL.name): "Temperature"])])

    when: "a document whose entry names another attribute is previewed"
    def preview = ConfigurationTemplateUtil.preview(asset, document(ThingAsset.DESCRIPTOR.name, [
      temperature: '{"name": "somethingElse", "type": "number", "meta": {"label": "Imported"}}'
    ]))

    then: "the map key decides which attribute is imported"
    preview.importableAttributes*.name == ["temperature"]
    preview.patchedAttributes.get("temperature").get().getMetaValue(MetaItemType.LABEL).orElse(null) == "Imported"
  }
}
