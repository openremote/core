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
package org.openremote.test.assets

import jakarta.ws.rs.WebApplicationException
import jakarta.ws.rs.core.HttpHeaders
import jakarta.ws.rs.core.MediaType
import org.hibernate.engine.jdbc.connections.spi.ConnectionProvider
import org.hibernate.engine.spi.SessionFactoryImplementor
import org.openremote.container.persistence.PersistenceService
import org.openremote.manager.asset.AssetStorageService
import org.openremote.manager.datapoint.AssetDatapointService
import org.openremote.manager.setup.SetupService
import org.openremote.manager.web.ManagerWebService
import org.openremote.model.asset.impl.LightAsset
import org.openremote.model.attribute.Attribute
import org.openremote.model.attribute.AttributeRef
import org.openremote.model.datapoint.AssetDatapointResource
import org.openremote.model.datapoint.DatapointExportFormat
import org.openremote.model.datapoint.DatapointExportInProgressException
import org.openremote.model.datapoint.DatapointQueryTooLargeException
import org.openremote.model.datapoint.ValueDatapoint
import org.openremote.model.query.AssetQuery
import org.openremote.model.query.filter.RealmPredicate
import org.openremote.setup.integration.KeycloakTestSetup
import org.openremote.setup.integration.ManagerTestSetup
import org.openremote.test.ManagerContainerTrait
import spock.lang.Specification
import spock.util.concurrent.PollingConditions

import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.charset.StandardCharsets
import java.time.Duration
import java.sql.Connection
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

import static org.openremote.model.Constants.KEYCLOAK_CLIENT_ID
import static org.openremote.model.value.ValueType.NUMBER

class AssetDatapointExportTest extends Specification implements ManagerContainerTrait {

  // Important for test is that we use a different TZ for DB than for JVM
  private static final String EXPORT_TEST_DATABASE_TIME_ZONE = ZoneId.systemDefault().id == "Europe/Amsterdam" ? "UTC" : "Europe/Amsterdam"
  private static final int EXPORT_TEST_DATABASE_POOL_SIZE = 5

  def "Test CSV export functionality for asset data points"() {

    given: "expected conditions"
    def conditions = new PollingConditions(timeout: 10, delay: 0.2)

    and: "the container is started with a bounded DB connection pool"
    def config = defaultConfig()
    config.put(PersistenceService.OR_DB_POOL_MIN_SIZE, Integer.toString(EXPORT_TEST_DATABASE_POOL_SIZE))
    config.put(PersistenceService.OR_DB_POOL_MAX_SIZE, Integer.toString(EXPORT_TEST_DATABASE_POOL_SIZE))
    def container = startContainer(config, defaultServices())
    def keycloakTestSetup = container.getService(SetupService.class).getTaskOfType(KeycloakTestSetup.class)
    def assetStorageService = container.getService(AssetStorageService.class)
    def assetDatapointService = container.getService(AssetDatapointService.class)
    def persistenceService = container.getService(PersistenceService.class)
    setDatabaseSessionTimeZone(persistenceService, EXPORT_TEST_DATABASE_TIME_ZONE, EXPORT_TEST_DATABASE_POOL_SIZE)
    assetDatapointService.datapointExportLimit = 1000

    and: "the database session timezone is different from the JVM timezone"
    assert getDatabaseSessionTimeZone(persistenceService) == EXPORT_TEST_DATABASE_TIME_ZONE
    assert ZoneId.systemDefault() != ZoneId.of(EXPORT_TEST_DATABASE_TIME_ZONE)

    when: "requesting the first light asset in City realm"
    def asset = assetStorageService.find(
            new AssetQuery()
            .types(LightAsset.class)
            .realm(new RealmPredicate(keycloakTestSetup.realmCity.name))
            .names("Light 1")
    )

    then: "asset should exist and be correct"
    def assetName = "Light 1"
    def attributeName = "brightness"
    def dateTime = LocalDateTime.now()
    assert asset != null // light 1, 2 and 3
    assert asset.name == assetName
    assert asset.attributes.has(attributeName)

    and: "no datapoints should exist"
    conditions.eventually {
      def datapoints = assetDatapointService.getDatapoints(new AttributeRef(asset.getId(), attributeName))
      assert datapoints.isEmpty()
    }

    /* ------------------------- */

    when: "datapoints are added to the asset"
    assetDatapointService.upsertValues(asset.getId(), attributeName,
            [
              new ValueDatapoint<>(dateTime.minusMinutes(25).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli(), 50d),
              new ValueDatapoint<>(dateTime.minusMinutes(20).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli(), 40d),
              new ValueDatapoint<>(dateTime.minusMinutes(15).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli(), 30d),
              new ValueDatapoint<>(dateTime.minusMinutes(10).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli(), 20d),
              new ValueDatapoint<>(dateTime.minusMinutes(5).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli(), 10d),
            ]
    )

    then: "the default CSV export should return a stream"
    def inputStream1 = assetDatapointService.exportDatapoints(
            [new AttributeRef(asset.id, attributeName)] as AttributeRef[],
            dateTime.minusMinutes(30).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli(),
            dateTime.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
    )

    and: "the CSV export should contain all 5 data points"
    def csvExport1Lines = inputStream1.readLines()
    assert csvExport1Lines.size() == 6
    assert csvExport1Lines[1].endsWith("10.0")
    assert csvExport1Lines[2].endsWith("20.0")
    assert csvExport1Lines[3].endsWith("30.0")
    assert csvExport1Lines[4].endsWith("40.0")
    assert csvExport1Lines[5].endsWith("50.0")

    /* ------------------------- */

    when: "exporting with format CSV_CROSSTAB"
    def inputStream2 = assetDatapointService.exportDatapoints(
            [new AttributeRef(asset.id, attributeName)] as AttributeRef[],
            dateTime.minusMinutes(30).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli(),
            dateTime.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli(),
            DatapointExportFormat.CSV_CROSSTAB
    )

    then: "the crosstab CSV export should contain all 5 data points in columnar format"
    def csvExport2Lines = inputStream2.readLines()
    assert csvExport2Lines.size() == 6 // header + 5 data rows
    assert csvExport2Lines[0].contains("timestamp")
    assert csvExport2Lines[0].contains(assetName + " : " + attributeName)

    /* ------------------------- */

    when: "exporting with format CSV_CROSSTAB_MINUTE"
    def inputStream3 = assetDatapointService.exportDatapoints(
            [new AttributeRef(asset.id, attributeName)] as AttributeRef[],
            dateTime.minusMinutes(30).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli(),
            dateTime.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli(),
            DatapointExportFormat.CSV_CROSSTAB_MINUTE
    )

    then: "the time-bucketed CSV export should contain aggregated data with correct values"
    def csvExport3Lines = inputStream3.readLines()
    assert csvExport3Lines.size() >= 2 // header + at least 1 aggregated row
    assert csvExport3Lines[0].contains("timestamp")
    assert csvExport3Lines[0].contains(assetName + " : " + attributeName)

    and: "the aggregated values should be correct averages within 1-minute buckets"
    // Each datapoint is 5 minutes apart, so each should be in its own 1-minute bucket
    // Therefore we should have 5 rows of data (one per bucket)
    assert csvExport3Lines.size() == 6 // header + 5 buckets

    // Extract the values from the CSV (skip header, get last column which is the brightness value)
    def values = csvExport3Lines[1..5].collect { line ->
      def parts = line.split(',')
      parts.size() > 1 ? parts[1].trim() : null
    }.findAll { it != null && it != '' }

    // Should have 5 values, one per bucket, matching our input: 10, 20, 30, 40, 50
    assert values.size() == 5
    assert values.contains("10.000") || values.contains("10")
    assert values.contains("20.000") || values.contains("20")
    assert values.contains("30.000") || values.contains("30")
    assert values.contains("40.000") || values.contains("40")
    assert values.contains("50.000") || values.contains("50")

    /* ------------------------- */

    when: "the limit of data export is lowered to 4"
    assetDatapointService.datapointExportLimit = 4

    and: "we try to export the same amount of data points"
    def inputStream4 = assetDatapointService.exportDatapoints(
            [new AttributeRef(asset.id, attributeName)] as AttributeRef[],
            dateTime.minusMinutes(30).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli(),
            dateTime.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
    )

    then: "the CSV export should throw an exception"
    thrown(DatapointQueryTooLargeException)

    /* ------------------------- */

    cleanup: "Remove the limit on datapoint querying"
    if (assetDatapointService != null) {
      assetDatapointService.datapointExportLimit = assetDatapointService.OR_DATA_POINTS_EXPORT_LIMIT_DEFAULT
    }
    if (persistenceService != null) {
      setDatabaseSessionTimeZone(persistenceService, "UTC", EXPORT_TEST_DATABASE_POOL_SIZE)
    }
  }

  def "Export query is not vulnerable to SQL injection via attributeRefs"() {

    given: "expected conditions"
    def conditions = new PollingConditions(timeout: 10, delay: 0.2)

    and: "the container is started"
    def container = startContainer(defaultConfig(), defaultServices())
    def keycloakTestSetup = container.getService(SetupService.class).getTaskOfType(KeycloakTestSetup.class)
    def assetStorageService = container.getService(AssetStorageService.class)
    def assetDatapointService = container.getService(AssetDatapointService.class)

    and: "ensure there are no datapoints"
    assetDatapointService.purgeDataPoints()

    when: "requesting the first light asset in City realm"
    def asset = assetStorageService.find(
            new AssetQuery()
            .types(LightAsset.class)
            .realm(new RealmPredicate(keycloakTestSetup.realmCity.name))
            .names("Light 1")
    )

    then: "asset should exist and be correct"
    assert asset != null

    when: "exporting with a malicious attribute name"
    def injectedAttributeName = "x')) UNION ((SELECT now()::timestamp, table_name::text, 'injected'::text, NULL::jsonb FROM information_schema.tables WHERE table_schema='public"
    def csvExport = assetDatapointService.exportDatapoints(
            [new AttributeRef(asset.id, injectedAttributeName)] as AttributeRef[],
            LocalDateTime.now().minusMinutes(30).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli(),
            LocalDateTime.now().atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
    )

    then: "the CSV export should not contain injected rows"
    assert csvExport != null
    def csvExportLines = csvExport.readLines()
    assert csvExportLines.size() == 1
  }

  def "Crosstab exports treat asset names with SQL delimiters as CSV labels"() {

    given: "the container is started"
    def container = startContainer(defaultConfig(), defaultServices())
    def keycloakTestSetup = container.getService(SetupService.class).getTaskOfType(KeycloakTestSetup.class)
    def assetStorageService = container.getService(AssetStorageService.class)
    def assetDatapointService = container.getService(AssetDatapointService.class)
    assetDatapointService.datapointExportLimit = 10000

    and: "ensure there are no datapoints"
    assetDatapointService.purgeDataPoints()

    and: "an asset name contains SQL delimiter syntax"
    def asset = assetStorageService.find(
            new AssetQuery()
            .types(LightAsset.class)
            .realm(new RealmPredicate(keycloakTestSetup.realmCity.name))
            .names("Light 1")
    )
    assert asset != null
    def originalName = asset.name
    def maliciousAssetName = 'SQL "delimiter" $cat$ -- label'
    def attributeName = "brightness"
    asset.name = maliciousAssetName
    asset = assetStorageService.merge(asset)

    and: "the asset has one datapoint for a real exported attribute"
    def dateTime = LocalDateTime.now()
    assetDatapointService.upsertValues(
            asset.getId(),
            attributeName,
            [
              new ValueDatapoint<>(dateTime.minusMinutes(1).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli(), 42d)
            ]
    )

    expect: "both crosstab formats export the datapoint without treating the asset name as SQL"
    [DatapointExportFormat.CSV_CROSSTAB, DatapointExportFormat.CSV_CROSSTAB_MINUTE].each { format ->
      def csvExport = assetDatapointService.exportDatapoints(
              [new AttributeRef(asset.id, attributeName)] as AttributeRef[],
              dateTime.minusMinutes(5).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli(),
              dateTime.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli(),
              format
      ).getText(StandardCharsets.UTF_8.name())
      def csvExportLines = csvExport.readLines()

      assert csvExportLines.size() == 2
      assert parseCsvLine(csvExportLines[0]) == ["timestamp", maliciousAssetName + " : " + attributeName]
      assert csvExportLines[1].contains("42")
    }

    cleanup: "restore the fixture asset name"
    if (assetStorageService != null && asset != null && originalName != null) {
      def currentAsset = assetStorageService.find(asset.id, true)
      if (currentAsset != null) {
        currentAsset.name = originalName
        assetStorageService.merge(currentAsset)
      }
    }
    if (assetDatapointService != null) {
      assetDatapointService.datapointExportLimit = assetDatapointService.OR_DATA_POINTS_EXPORT_LIMIT_DEFAULT
    }
  }

  def "Export query is not vulnerable to SQL injection via REST API"() {

    given: "the container is started"
    def container = startContainer(defaultConfig(), defaultServices())
    def keycloakTestSetup = container.getService(SetupService.class).getTaskOfType(KeycloakTestSetup.class)
    def assetStorageService = container.getService(AssetStorageService.class)
    def assetDatapointService = container.getService(AssetDatapointService.class)
    assetDatapointService.datapointExportLimit = 10000

    and: "ensure there are no datapoints"
    assetDatapointService.purgeDataPoints()

    and: "a resource client is created"
    def accessToken = authenticate(
            container,
            keycloakTestSetup.realmCity.name,
            KEYCLOAK_CLIENT_ID,
            "smartcity",
            "smartcity"
    )
    def response = null

    when: "exporting with a malicious attribute name via REST API"
    def asset = assetStorageService.find(
            new AssetQuery()
            .types(LightAsset.class)
            .realm(new RealmPredicate(keycloakTestSetup.realmCity.name))
            .names("Light 1")
    )
    assert asset != null
    def injectedAttributeName = "x')) UNION ((SELECT now()::timestamp, table_name::text, 'injected'::text, NULL::jsonb FROM information_schema.tables WHERE table_schema='public"
    def attributeRefsJson = "[{\"id\":\"${asset.id}\",\"name\":\"${injectedAttributeName}\"}]"
    def encodedAttributeRefs = URLEncoder.encode(attributeRefsJson, StandardCharsets.UTF_8.toString()).replace("+", "%20")
    def fromTimestamp = LocalDateTime.now().minusMinutes(30).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
    def toTimestamp = LocalDateTime.now().atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
    def baseUri = serverUri(serverPort).clone()
            .replacePath(ManagerWebService.API_PATH)
            .path(keycloakTestSetup.realmCity.name)
            .path("asset")
            .path("datapoint")
            .path("export")
            .build()
    def url = new URL("${baseUri}?attributeRefs=${encodedAttributeRefs}&fromTimestamp=${fromTimestamp}&toTimestamp=${toTimestamp}")
    response = (HttpURLConnection) url.openConnection()
    response.setRequestMethod("GET")
    response.setRequestProperty("Authorization", "Bearer ${accessToken}")
    response.setRequestProperty("Accept", "application/zip")
    response.connect()

    then: "the REST API should reject the unknown attribute name"
    response.responseCode == 404

    cleanup: "Remove the limit on datapoint exporting"
    if (response != null) {
      response.disconnect()
    }
    assetDatapointService.datapointExportLimit = assetDatapointService.OR_DATA_POINTS_EXPORT_LIMIT_DEFAULT
  }

  def "Restricted users cannot export datapoints for linked non-restricted attributes"() {
    given: "the container is started"
    def container = startContainer(defaultConfig(), defaultServices())
    def keycloakTestSetup = container.getService(SetupService.class).getTaskOfType(KeycloakTestSetup.class)
    def managerTestSetup = container.getService(SetupService.class).getTaskOfType(ManagerTestSetup.class)
    def assetStorageService = container.getService(AssetStorageService.class)
    def assetDatapointService = container.getService(AssetDatapointService.class)
    assetDatapointService.datapointExportLimit = 10000

    and: "a linked asset has historical data for an attribute that is not restricted-readable"
    assetDatapointService.purgeDataPoints()
    def asset = assetStorageService.find(managerTestSetup.apartment1Id, true)
    def attributeName = "nonRestrictedHistory"
    asset.getAttributes().addOrReplace(new Attribute<>(attributeName, NUMBER, 0d))
    assetStorageService.merge(asset)

    def dateTime = LocalDateTime.now()
    assetDatapointService.upsertValues(
            asset.getId(),
            attributeName,
            [
              new ValueDatapoint<>(dateTime.minusMinutes(1).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli(), 42d)
            ]
    )

    and: "a restricted user is authenticated in the asset realm"
    def accessToken = authenticate(
            container,
            keycloakTestSetup.realmBuilding.name,
            KEYCLOAK_CLIENT_ID,
            "testuser3",
            "testuser3"
    )
    when: "the restricted user exports the historical datapoints"
    def response = null
    def attributeRefsJson = "[{\"id\":\"${asset.id}\",\"name\":\"${attributeName}\"}]"
    def encodedAttributeRefs = URLEncoder.encode(attributeRefsJson, StandardCharsets.UTF_8.toString()).replace("+", "%20")
    def fromTimestamp = dateTime.minusMinutes(5).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
    def toTimestamp = dateTime.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
    def baseUri = serverUri(serverPort).clone()
            .replacePath(ManagerWebService.API_PATH)
            .path(keycloakTestSetup.realmBuilding.name)
            .path("asset")
            .path("datapoint")
            .path("export")
            .build()
    def url = new URL("${baseUri}?attributeRefs=${encodedAttributeRefs}&fromTimestamp=${fromTimestamp}&toTimestamp=${toTimestamp}")
    response = (HttpURLConnection) url.openConnection()
    response.setRequestMethod("GET")
    response.setRequestProperty("Authorization", "Bearer ${accessToken}")
    response.setRequestProperty("Accept", "application/zip")
    response.connect()

    then: "the export endpoint should apply the same restricted attribute check"
    response.responseCode == 403

    cleanup: "Remove the limit on datapoint exporting"
    if (response != null) {
      response.disconnect()
    }
    assetDatapointService.datapointExportLimit = assetDatapointService.OR_DATA_POINTS_EXPORT_LIMIT_DEFAULT
  }

  def "Restricted users cannot get datapoint periods for linked non-restricted attributes"() {
    given: "the container is started"
    def container = startContainer(defaultConfig(), defaultServices())
    def keycloakTestSetup = container.getService(SetupService.class).getTaskOfType(KeycloakTestSetup.class)
    def managerTestSetup = container.getService(SetupService.class).getTaskOfType(ManagerTestSetup.class)
    def assetStorageService = container.getService(AssetStorageService.class)
    def assetDatapointService = container.getService(AssetDatapointService.class)

    and: "a linked asset has historical data for an attribute that is not restricted-readable"
    assetDatapointService.purgeDataPoints()
    def asset = assetStorageService.find(managerTestSetup.apartment1Id, true)
    def attributeName = "nonRestrictedHistoryPeriod"
    asset.getAttributes().addOrReplace(new Attribute<>(attributeName, NUMBER, 0d))
    assetStorageService.merge(asset)

    def dateTime = LocalDateTime.now()
    assetDatapointService.upsertValues(
            asset.getId(),
            attributeName,
            [
              new ValueDatapoint<>(dateTime.minusMinutes(1).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli(), 42d)
            ]
    )

    and: "a restricted user is authenticated in the asset realm"
    def accessToken = authenticate(
            container,
            keycloakTestSetup.realmBuilding.name,
            KEYCLOAK_CLIENT_ID,
            "testuser3",
            "testuser3"
    )

    when: "the restricted user requests the historical datapoint period"
    def response = null
    def encodedAssetId = URLEncoder.encode(asset.id, StandardCharsets.UTF_8.toString()).replace("+", "%20")
    def encodedAttributeName = URLEncoder.encode(attributeName, StandardCharsets.UTF_8.toString()).replace("+", "%20")
    def baseUri = serverUri(serverPort).clone()
            .replacePath(ManagerWebService.API_PATH)
            .path(keycloakTestSetup.realmBuilding.name)
            .path("asset")
            .path("datapoint")
            .path("periods")
            .build()
    def url = new URL("${baseUri}?assetId=${encodedAssetId}&attributeName=${encodedAttributeName}")
    response = (HttpURLConnection) url.openConnection()
    response.setRequestMethod("GET")
    response.setRequestProperty("Authorization", "Bearer ${accessToken}")
    response.setRequestProperty("Accept", "application/json")
    response.connect()

    then: "the period endpoint should apply the same restricted attribute check"
    response.responseCode == 403

    cleanup:
    if (response != null) {
      response.disconnect()
    }
  }

  def "Export output is unchanged for plain and crosstab formats"() {

    given: "the container is started"
    def container = startContainer(defaultConfig(), defaultServices())
    def keycloakTestSetup = container.getService(SetupService.class).getTaskOfType(KeycloakTestSetup.class)
    def assetStorageService = container.getService(AssetStorageService.class)
    def assetDatapointService = container.getService(AssetDatapointService.class)
    def persistenceService = container.getService(PersistenceService.class)
    assetDatapointService.datapointExportLimit = 10000

    and: "two attributes of one asset have datapoints at known timestamps"
    def asset = assetStorageService.find(
            new AssetQuery()
            .types(LightAsset.class)
            .realm(new RealmPredicate(keycloakTestSetup.realmCity.name))
            .names("Light 1")
    )
    assert asset != null
    def attributeA = "exportParityA"
    def attributeB = "exportParityB"
    def base = LocalDateTime.now().minusHours(3).withSecond(0).withNano(0)
    def millis = { LocalDateTime dateTime ->
      dateTime.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
    }
    def text = { LocalDateTime dateTime ->
      dateTime.format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss"))
    }
    assetDatapointService.upsertValues(asset.id, attributeA, [
      new ValueDatapoint<>(millis(base), 10d),
      new ValueDatapoint<>(millis(base.plusSeconds(30)), 20d),
      new ValueDatapoint<>(millis(base.plusMinutes(2)), 30d),
      // Outside the exported range
      new ValueDatapoint<>(millis(base.minusMinutes(10)), 99d),
      new ValueDatapoint<>(millis(base.plusMinutes(10)), 99d)
    ])
    assetDatapointService.upsertValues(asset.id, attributeB, [
      new ValueDatapoint<>(millis(base.plusSeconds(10)), 3000d),
      new ValueDatapoint<>(millis(base.plusMinutes(2).plusSeconds(10)), 4000d)
    ])
    def attributeRefs = [new AttributeRef(asset.id, attributeB), new AttributeRef(asset.id, attributeA)] as AttributeRef[]
    def export = { DatapointExportFormat format ->
      assetDatapointService.exportDatapoints(attributeRefs, millis(base.minusMinutes(1)), millis(base.plusMinutes(5)), format)
              .getText(StandardCharsets.UTF_8.name())
              .readLines()
    }

    expect: "the plain CSV export lists every datapoint in the range, newest first"
    export(DatapointExportFormat.CSV) == [
      "timestamp,name,attribute_name,value",
      "${text(base.plusMinutes(2).plusSeconds(10))},Light 1,${attributeB},4000.0",
      "${text(base.plusMinutes(2))},Light 1,${attributeA},30.0",
      "${text(base.plusSeconds(30))},Light 1,${attributeA},20.0",
      "${text(base.plusSeconds(10))},Light 1,${attributeB},3000.0",
      "${text(base)},Light 1,${attributeA},10.0"
    ]*.toString()

    and: "the crosstab export has one column per attribute in display order"
    export(DatapointExportFormat.CSV_CROSSTAB) == [
      "timestamp,Light 1 : ${attributeA},Light 1 : ${attributeB}",
      "${text(base)},10.0,",
      "${text(base.plusSeconds(10))},,3000.0",
      "${text(base.plusSeconds(30))},20.0,",
      "${text(base.plusMinutes(2))},30.0,",
      "${text(base.plusMinutes(2).plusSeconds(10))},,4000.0"
    ]*.toString()

    and: "the minute crosstab export averages each attribute per minute"
    export(DatapointExportFormat.CSV_CROSSTAB_MINUTE) == [
      "timestamp,Light 1 : ${attributeA},Light 1 : ${attributeB}",
      "${text(base)},15.000,3000.000",
      "${text(base.plusMinutes(2))},30.000,4000.000"
    ]*.toString()

    cleanup:
    if (asset != null) {
      deleteDatapoints(persistenceService, asset.id, [attributeA, attributeB])
    }
    if (assetDatapointService != null) {
      assetDatapointService.datapointExportLimit = assetDatapointService.OR_DATA_POINTS_EXPORT_LIMIT_DEFAULT
    }
  }

  def "Export query filters with literals so TimescaleDB excludes chunks outside the range"() {

    given: "the container is started"
    def container = startContainer(defaultConfig(), defaultServices())
    def keycloakTestSetup = container.getService(SetupService.class).getTaskOfType(KeycloakTestSetup.class)
    def assetStorageService = container.getService(AssetStorageService.class)
    def assetDatapointService = container.getService(AssetDatapointService.class)
    def persistenceService = container.getService(PersistenceService.class)

    and: "one attribute has datapoints spread over several chunks"
    def asset = assetStorageService.find(
            new AssetQuery()
            .types(LightAsset.class)
            .realm(new RealmPredicate(keycloakTestSetup.realmCity.name))
            .names("Light 1")
    )
    assert asset != null
    def attributeName = "exportChunkExclusion"
    // Chunk intervals are whole days and chunks start at midnight, so the hour before noon on this
    // fixed day never spans two chunks (and no other feature writes datapoints near it)
    def anchor = LocalDateTime.of(2020, 1, 6, 12, 0)
    def millis = { LocalDateTime dateTime ->
      dateTime.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
    }
    assetDatapointService.upsertValues(asset.id, attributeName, [10, 20, 30, 40].collect { days ->
      new ValueDatapoint<>(millis(anchor.minusDays(days)), (double) days)
    } + [new ValueDatapoint<>(millis(anchor.minusMinutes(30)), 1d)])
    def scannedChunkCount = { String where ->
      def plan = withConnection(persistenceService) { connection ->
        queryStrings(connection, "explain select ad.timestamp, ad.value from asset_datapoint ad where " + where).join("\n")
      }
      (plan =~ /(?<!compress)_hyper_\d+_\d+_chunk/).collect { it }.unique().size()
    }
    def sqlTimestamp = { LocalDateTime dateTime ->
      "TIMESTAMP '" + dateTime.format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss")) + "'"
    }
    assert scannedChunkCount("ad.timestamp >= ${sqlTimestamp(anchor.minusDays(41))} and ad.timestamp <= ${sqlTimestamp(anchor)}") >= 3

    when: "the filter for a 1 hour export of that attribute is built"
    def from = millis(anchor.minusHours(1))
    def to = millis(anchor)
    def attributeRefs = [new AttributeRef(asset.id, attributeName)] as AttributeRef[]
    def filter = assetDatapointService.buildExportFilter(attributeRefs, from, to)
    def exportQuery = assetDatapointService.buildCopyToStdoutQuery(DatapointExportFormat.CSV, filter, [])

    then: "the time bounds and the attribute filter are literals in the COPY query"
    filter.contains("ad.timestamp >= TIMESTAMP '")
    filter.contains("ad.timestamp <= TIMESTAMP '")
    filter.contains("(ad.entity_id, ad.attribute_name) in ((E'${asset.id}', E'${attributeName}'))")
    exportQuery.contains(filter)
    !exportQuery.contains("tmp_export")

    and: "the planner only reads the chunk that holds the requested hour"
    scannedChunkCount(filter) == 1

    and: "the filter returns only the datapoint in that hour"
    withConnection(persistenceService) { connection ->
      queryStrings(connection, "select ad.value::text from asset_datapoint ad where " + filter)
    } == ["1.0"]

    cleanup:
    if (asset != null) {
      deleteDatapoints(persistenceService, asset.id, [attributeName])
    }
  }

  def "Export SQL literals keep quotes and backslashes inside the literal"() {

    given: "the container is started with a bounded DB connection pool"
    def config = defaultConfig()
    config.put(PersistenceService.OR_DB_POOL_MIN_SIZE, Integer.toString(EXPORT_TEST_DATABASE_POOL_SIZE))
    config.put(PersistenceService.OR_DB_POOL_MAX_SIZE, Integer.toString(EXPORT_TEST_DATABASE_POOL_SIZE))
    def container = startContainer(config, defaultServices())
    def keycloakTestSetup = container.getService(SetupService.class).getTaskOfType(KeycloakTestSetup.class)
    def assetStorageService = container.getService(AssetStorageService.class)
    def assetDatapointService = container.getService(AssetDatapointService.class)
    def persistenceService = container.getService(PersistenceService.class)
    assetDatapointService.datapointExportLimit = 10000

    and: "an attribute name with quotes and backslashes has datapoints"
    def asset = assetStorageService.find(
            new AssetQuery()
            .types(LightAsset.class)
            .realm(new RealmPredicate(keycloakTestSetup.realmCity.name))
            .names("Light 1")
    )
    assert asset != null
    def quotedName = "it's \\' a \\\\ ''name\\"
    def dateTime = LocalDateTime.now().minusHours(5).withNano(0)
    def millis = { LocalDateTime value ->
      value.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
    }
    assetDatapointService.upsertValues(asset.id, quotedName, [new ValueDatapoint<>(millis(dateTime), 7d)])
    def injectedNames = [
      "x')) UNION ((SELECT now()::timestamp, table_name::text, 'injected'::text, NULL::jsonb FROM information_schema.tables WHERE table_schema='public",
      "x\\')) UNION ((SELECT now()::timestamp, table_name::text, 'injected'::text, NULL::jsonb FROM information_schema.tables WHERE table_schema='public",
      "x\\'')) UNION ((SELECT now()::timestamp, table_name::text, 'injected'::text, NULL::jsonb FROM information_schema.tables WHERE table_schema='public",
      "x'', ''col_0''); select 1; --",
      "x\\'', \\''col_0\\''); select 1; --"
    ]
    def export = { String name, DatapointExportFormat format ->
      assetDatapointService.exportDatapoints(
              [new AttributeRef(asset.id, name)] as AttributeRef[],
              millis(dateTime.minusMinutes(1)),
              millis(dateTime.plusMinutes(1)),
              format
      ).getText(StandardCharsets.UTF_8.name()).readLines()
    }

    expect: "each literal evaluates to the original text, also when nested in a second literal"
    ["off", "on"].each { setting ->
      withConnection(persistenceService) { connection ->
        execute(connection, "set standard_conforming_strings = ${setting}")
        try {
          ([quotedName] + injectedNames).each { value ->
            def literal = AssetDatapointService.toSqlStringLiteral(value)
            assert queryStrings(connection, "select " + literal) == [value]
            assert queryStrings(connection, "select " + AssetDatapointService.toSqlStringLiteral(literal)) == [literal]
          }
        } finally {
          execute(connection, "reset standard_conforming_strings")
        }
      }
    }

    and: "every format exports the quoted attribute, whatever standard_conforming_strings is"
    ["off", "on"].each { setting ->
      setDatabaseSessionSetting(persistenceService, "standard_conforming_strings", setting, EXPORT_TEST_DATABASE_POOL_SIZE)
      def plain = export(quotedName, DatapointExportFormat.CSV)
      assert plain.size() == 2
      assert parseCsvLine(plain[1]).subList(1, 4) == ["Light 1", quotedName, "7.0"]
      def crosstab = export(quotedName, DatapointExportFormat.CSV_CROSSTAB)
      assert crosstab.size() == 2
      assert parseCsvLine(crosstab[1])[1] == "7.0"
      def crosstabMinute = export(quotedName, DatapointExportFormat.CSV_CROSSTAB_MINUTE)
      assert crosstabMinute.size() == 2
      assert parseCsvLine(crosstabMinute[1])[1] == "7.000"

      // Names that try to close the literal match nothing
      injectedNames.each { name ->
        DatapointExportFormat.values().each { format ->
          assert export(name, format).size() == 1
        }
      }
    }

    cleanup:
    if (persistenceService != null) {
      setDatabaseSessionSetting(persistenceService, "standard_conforming_strings", "on", EXPORT_TEST_DATABASE_POOL_SIZE)
      if (asset != null) {
        deleteDatapoints(persistenceService, asset.id, [quotedName])
      }
    }
    if (assetDatapointService != null) {
      assetDatapointService.datapointExportLimit = assetDatapointService.OR_DATA_POINTS_EXPORT_LIMIT_DEFAULT
    }
  }

  def "Only one datapoint export runs at a time"() {

    given: "expected conditions"
    def conditions = new PollingConditions(timeout: 10, delay: 0.2)

    and: "the container is started"
    def container = startContainer(defaultConfig(), defaultServices())
    def keycloakTestSetup = container.getService(SetupService.class).getTaskOfType(KeycloakTestSetup.class)
    def assetStorageService = container.getService(AssetStorageService.class)
    def assetDatapointService = container.getService(AssetDatapointService.class)
    def persistenceService = container.getService(PersistenceService.class)
    assetDatapointService.datapointExportLimit = 10000

    and: "an attribute has two datapoints"
    def asset = assetStorageService.find(
            new AssetQuery()
            .types(LightAsset.class)
            .realm(new RealmPredicate(keycloakTestSetup.realmCity.name))
            .names("Light 1")
    )
    assert asset != null
    def attributeName = "exportSingleSlot"
    // The REST API only exports attributes the asset has
    asset.getAttributes().addOrReplace(new Attribute<>(attributeName, NUMBER, 0d))
    asset = assetStorageService.merge(asset)
    def dateTime = LocalDateTime.now().minusHours(1).withNano(0)
    def millis = { LocalDateTime value ->
      value.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
    }
    assetDatapointService.upsertValues(asset.id, attributeName, [
      new ValueDatapoint<>(millis(dateTime), 1d),
      new ValueDatapoint<>(millis(dateTime.plusSeconds(10)), 2d)
    ])
    def attributeRefs = [new AttributeRef(asset.id, attributeName)] as AttributeRef[]
    def export = {
      ->
      assetDatapointService.exportDatapoints(
              attributeRefs,
              millis(dateTime.minusMinutes(1)),
              millis(dateTime.plusMinutes(1)),
              DatapointExportFormat.CSV
      )
    }

    and: "a user is authenticated"
    def accessToken = authenticate(
            container,
            keycloakTestSetup.realmCity.name,
            KEYCLOAK_CLIENT_ID,
            "smartcity",
            "smartcity"
    )
    // getDatapointExport takes a @Suspended AsyncResponse, which the client proxy sees as the request
    // body, so it needs a default @Consumes type to build the request (null is sent as no body)
    def datapointResource = getClientApiTarget(serverUri(serverPort), keycloakTestSetup.realmCity.name, accessToken)
            .proxyBuilder(AssetDatapointResource.class)
            .defaultConsumes(MediaType.APPLICATION_JSON_TYPE)
            .build()

    when: "an export is running"
    assetDatapointService.@runningExport.set(new AssetDatapointService.DatapointExport())

    and: "another export is requested"
    export()

    then: "it is rejected"
    thrown(DatapointExportInProgressException)

    when: "another export is requested through the REST API"
    datapointResource.getDatapointExport(
            null,
            "[{\"id\":\"${asset.id}\",\"name\":\"${attributeName}\"}]",
            millis(dateTime.minusMinutes(1)),
            millis(dateTime.plusMinutes(1)),
            DatapointExportFormat.CSV
    )

    then: "it is rejected with 429 and asked to retry once the running export has timed out at the latest"
    WebApplicationException ex = thrown()
    ex.response.withCloseable { r ->
      assert r.status == 429
      assert r.getHeaderString(HttpHeaders.RETRY_AFTER) == Integer.toString(Math.ceilDiv(assetDatapointService.datapointExportTimeoutMillis, 1000))
      return true
    }

    when: "the running export ends"
    assetDatapointService.@runningExport.set(null)

    then: "a new export succeeds"
    export().getText(StandardCharsets.UTF_8.name()).readLines().size() == 3

    and: "it is released once it has been read to the end, so the next export can start straight away"
    assetDatapointService.@runningExport.get() == null

    when: "an export is too large"
    assetDatapointService.datapointExportLimit = 1
    export()

    then: "it is rejected"
    thrown(DatapointQueryTooLargeException)

    and: "it is released"
    assetDatapointService.@runningExport.get() == null

    when: "an export is closed before it has been read"
    assetDatapointService.datapointExportLimit = 10000
    export().close()

    then: "it is cancelled and released"
    conditions.eventually {
      assert assetDatapointService.@runningExport.get() == null
    }

    and: "the next export succeeds"
    export().getText(StandardCharsets.UTF_8.name()).readLines().size() == 3

    cleanup:
    if (assetDatapointService != null) {
      assetDatapointService.@runningExport.set(null)
      assetDatapointService.datapointExportLimit = assetDatapointService.OR_DATA_POINTS_EXPORT_LIMIT_DEFAULT
    }
    if (asset != null) {
      deleteDatapoints(persistenceService, asset.id, [attributeName])
      def currentAsset = assetStorageService.find(asset.id, true)
      if (currentAsset != null) {
        currentAsset.getAttributes().remove(attributeName)
        assetStorageService.merge(currentAsset)
      }
    }
  }

  def "A datapoint export whose reader stops reading is ended by the export timeout"() {

    given: "expected conditions"
    def conditions = new PollingConditions(timeout: 30, delay: 0.2)

    and: "the container is started"
    def container = startContainer(defaultConfig(), defaultServices())
    def keycloakTestSetup = container.getService(SetupService.class).getTaskOfType(KeycloakTestSetup.class)
    def assetStorageService = container.getService(AssetStorageService.class)
    def assetDatapointService = container.getService(AssetDatapointService.class)
    def persistenceService = container.getService(PersistenceService.class)
    assetDatapointService.datapointExportLimit = 0

    and: "an attribute has more datapoints than fit in the export pipe and the network buffers"
    def asset = assetStorageService.find(
            new AssetQuery()
            .types(LightAsset.class)
            .realm(new RealmPredicate(keycloakTestSetup.realmCity.name))
            .names("Light 1")
    )
    assert asset != null
    def attributeName = "exportTimeout"
    // The REST API only exports attributes the asset has
    asset.getAttributes().addOrReplace(new Attribute<>(attributeName, NUMBER, 0d))
    asset = assetStorageService.merge(asset)
    def datapointCount = 400000
    persistenceService.doTransaction { em ->
      em.createNativeQuery(
              "insert into asset_datapoint (timestamp, entity_id, attribute_name, value) " +
              "select localtimestamp - g * interval '100 milliseconds', ?1, ?2, to_jsonb(g) " +
              "from generate_series(1, ?3) g")
              .setParameter(1, asset.id)
              .setParameter(2, attributeName)
              .setParameter(3, datapointCount)
              .executeUpdate()
    }
    def fromTimestamp = System.currentTimeMillis() - Duration.ofDays(1).toMillis()
    def toTimestamp = System.currentTimeMillis() + Duration.ofDays(1).toMillis()
    def attributeRefs = [new AttributeRef(asset.id, attributeName)] as AttributeRef[]
    def export = {
      ->
      assetDatapointService.exportDatapoints(attributeRefs, fromTimestamp, toTimestamp, DatapointExportFormat.CSV)
    }

    when: "the export timeout is short and an export is started but not read"
    assetDatapointService.datapointExportTimeoutMillis = 2000
    def unreadExport = export()

    then: "the export is ended by the timeout although it is blocked writing to the pipe"
    conditions.eventually {
      assert assetDatapointService.@runningExport.get() == null
    }

    when: "the reader reads the export after all"
    unreadExport.withCloseable { it.bytes }

    then: "it is told the export is incomplete instead of reaching its end"
    thrown(IOException)

    when: "the export timeout is long enough"
    assetDatapointService.datapointExportTimeoutMillis = AssetDatapointService.OR_DATA_POINTS_EXPORT_TIMEOUT_MS_DEFAULT

    then: "the next export is complete"
    export().withCloseable {
      it.getText(StandardCharsets.UTF_8.name()).readLines().size()
    } == datapointCount + 1

    when: "the export timeout is short and an export is requested through the REST API by a client that does not read the response"
    assetDatapointService.datapointExportTimeoutMillis = 2000
    def accessToken = authenticate(
            container,
            keycloakTestSetup.realmCity.name,
            KEYCLOAK_CLIENT_ID,
            "smartcity",
            "smartcity"
    )
    def attributeRefsJson = URLEncoder.encode("[{\"id\":\"${asset.id}\",\"name\":\"${attributeName}\"}]", StandardCharsets.UTF_8)
    def exportUri = URI.create(
            serverUri(serverPort).replacePath(ManagerWebService.API_PATH).path(keycloakTestSetup.realmCity.name).path("asset/datapoint/export").build().toString() +
            "?attributeRefs=${attributeRefsJson}&fromTimestamp=${fromTimestamp}&toTimestamp=${toTimestamp}&format=CSV")
    def httpClient = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build()
    def response = httpClient.send(
            HttpRequest.newBuilder(exportUri).header(HttpHeaders.AUTHORIZATION, "Bearer ${accessToken}").GET().build(),
            HttpResponse.BodyHandlers.ofInputStream())

    then: "the response has started"
    response.statusCode() == 200

    and: "the export is ended by the timeout while the client is not reading"
    conditions.eventually {
      assert assetDatapointService.@runningExport.get() == null
    }

    when: "the client reads the response after all"
    response.body().withCloseable { it.bytes }

    then: "the response is cut off, so the client cannot mistake it for a complete export"
    thrown(IOException)

    cleanup:
    if (assetDatapointService != null) {
      assetDatapointService.@runningExport.set(null)
      assetDatapointService.datapointExportLimit = AssetDatapointService.OR_DATA_POINTS_EXPORT_LIMIT_DEFAULT
      assetDatapointService.datapointExportTimeoutMillis = AssetDatapointService.OR_DATA_POINTS_EXPORT_TIMEOUT_MS_DEFAULT
    }
    if (asset != null) {
      deleteDatapoints(persistenceService, asset.id, [attributeName])
      def currentAsset = assetStorageService.find(asset.id, true)
      if (currentAsset != null) {
        currentAsset.getAttributes().remove(attributeName)
        assetStorageService.merge(currentAsset)
      }
    }
  }

  private static List<String> queryStrings(Connection connection, String sql) {
    def statement = connection.createStatement()
    try {
      def resultSet = statement.executeQuery(sql)
      try {
        def values = []
        while (resultSet.next()) {
          values.add(resultSet.getString(1))
        }
        return values
      } finally {
        resultSet.close()
      }
    } finally {
      statement.close()
    }
  }

  private static void execute(Connection connection, String sql) {
    def statement = connection.createStatement()
    try {
      statement.execute(sql)
    } finally {
      statement.close()
    }
  }

  private static void setDatabaseSessionSetting(PersistenceService persistenceService, String name, String value, int connectionCount) {
    def connectionProvider = getConnectionProvider(persistenceService)
    def connections = []
    try {
      connectionCount.times {
        connections.add(connectionProvider.getConnection())
      }
      connections.each { connection ->
        execute(connection, "set ${name} = ${value}")
      }
    } finally {
      connections.each { connection ->
        connectionProvider.closeConnection(connection)
      }
    }
  }

  private static List<String> parseCsvLine(String line) {
    def fields = []
    def current = new StringBuilder()
    boolean quoted = false

    for (int i = 0; i <line.length(); i++) {
      char c = line.charAt(i)
      if (quoted) {
        if (c == '"') {
          if (i + 1 <line.length() && line.charAt(i + 1) == '"') {
            current.append('"')
            i++
          } else {
            quoted = false
          }
        } else {
          current.append(c)
        }
      } else if (c == '"') {
        quoted = true
      } else if (c == ',') {
        fields.add(current.toString())
        current.setLength(0)
      } else {
        current.append(c)
      }
    }

    fields.add(current.toString())
    return fields
  }

  private static void setDatabaseSessionTimeZone(PersistenceService persistenceService, String timeZone, int connectionCount) {
    setDatabaseSessionSetting(persistenceService, "TimeZone", "'${timeZone}'", connectionCount)
  }

  private static String getDatabaseSessionTimeZone(PersistenceService persistenceService) {
    withConnection(persistenceService) { connection ->
      queryStrings(connection, "select current_setting('TimeZone')").first()
    }
  }

  private static void deleteDatapoints(PersistenceService persistenceService, String assetId, List<String> attributeNames) {
    persistenceService.doTransaction { em ->
      em.createQuery("delete from AssetDatapoint dp where dp.assetId = ?1 and dp.attributeName in ?2")
              .setParameter(1, assetId)
              .setParameter(2, attributeNames)
              .executeUpdate()
    }
  }

  private static <T> T withConnection(PersistenceService persistenceService, Closure<T> closure) {
    def connectionProvider = getConnectionProvider(persistenceService)
    def connection = connectionProvider.getConnection()
    try {
      return closure.call(connection)
    } finally {
      connectionProvider.closeConnection(connection)
    }
  }

  private static ConnectionProvider getConnectionProvider(PersistenceService persistenceService) {
    return persistenceService.entityManagerFactory
            .unwrap(SessionFactoryImplementor.class)
            .serviceRegistry
            .requireService(ConnectionProvider.class)
  }
}
