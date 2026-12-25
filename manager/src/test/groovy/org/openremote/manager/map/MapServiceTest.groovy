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
package org.openremote.manager.map

import com.fasterxml.jackson.databind.node.ObjectNode
import org.openremote.manager.app.ConfigurationService
import org.openremote.model.manager.MapConfig
import org.openremote.model.util.ValueUtil
import spock.lang.Specification
import spock.lang.TempDir

import java.nio.file.Files
import java.nio.file.Path
import java.sql.DriverManager

class MapServiceTest extends Specification {

  static final URI HOST = URI.create("https://demo.example.com")

  @TempDir
  Path customTilesDir

  String persistedConfig = config("""
    "tiles": ["https://tiles.example.com/{z}/{x}/{y}.pbf"],
    "maxzoom": 14,
    "custom": true
  """)

  MapService mapService = new MapService(pathPrefix: "")

  def setup() {
    mapService.configurationService = Stub(ConfigurationService) {
      getMapTilesPath() >> null
      getCustomMapTilesPath(_) >> { boolean findFile ->
        def file = customTilesDir.resolve("custom.mbtiles")
        findFile && Files.exists(file) ? file : customTilesDir
      }
      getMapConfig() >> { ValueUtil.JSON.readTree(persistedConfig) }
      saveMapConfig(_) >> { ObjectNode config ->
        persistedConfig = ValueUtil.JSON.writeValueAsString(config)
      }
    }
  }

  def "an online map server is served without map tiles"() {
    when:
    def tilesPath = mapService.setData(false)
    def settings = mapService.getMapSettings("master", HOST)

    then: "the configuration is not changed by missing metadata"
    tilesPath == null
    settings == ValueUtil.JSON.readTree(persistedConfig)
  }

  def "an online map server can be saved without map tiles"() {
    given:
    mapService.setData(false)
    def mapConfig = ValueUtil.parse("""{
      "options": { "default": { "zoom": 10 } },
      "sources": {
        "vector_tiles": {
          "type": "vector",
          "tiles": ["https://other.example.com/{z}/{x}/{y}.pbf"],
          "custom": true
        }
      }
    }""", MapConfig).get()

    when:
    mapService.saveMapConfig(mapConfig)
    def settings = mapService.getMapSettings("master", HOST)

    then:
    settings.at("/version").asInt() == 8
    settings.at("/options/default/zoom").asInt() == 10
    settings.at("/sources/vector_tiles/tiles/0").asText() == "https://other.example.com/{z}/{x}/{y}.pbf"
    settings.at("/layers/0/id").asText() == "background"
  }

  def "metadata and tiles are no longer served once the only map tiles are deleted"() {
    given: "a configuration that uses the uploaded map tiles"
    persistedConfig = config('"url": "mbtiles://mapdata.mbtiles"')
    createMapTiles(customTilesDir.resolve("custom.mbtiles"))
    mapService.setData(false)

    when:
    def vectorTiles = mapService.getMapSettings("master", HOST).at("/sources/vector_tiles")

    then:
    vectorTiles.get("maxzoom").asInt() == 12
    vectorTiles.get("attribution").asText() == "Test tiles"
    mapService.getMapTile(0, 0, 0) == [1, 2, 3] as byte[]

    when:
    mapService.deleteUploadedFile()
    vectorTiles = mapService.getMapSettings("master", HOST).at("/sources/vector_tiles")

    then:
    vectorTiles == ValueUtil.JSON.readTree("""{
      "type": "vector",
      "tiles": ["https://demo.example.com/api/master/map/tile/{z}/{x}/{y}"]
    }""")
    mapService.getMapTile(0, 0, 0) == null
  }

  private static String config(String vectorTiles) {
    """{
      "version": 8,
      "options": { "default": { "center": [4.48, 51.91], "zoom": 15 } },
      "sources": { "vector_tiles": { "type": "vector", ${vectorTiles} } },
      "sprite": "https://tiles.example.com/sprite",
      "glyphs": "https://tiles.example.com/{fontstack}/{range}.pbf",
      "layers": [{ "id": "background", "type": "background" }]
    }"""
  }

  private static void createMapTiles(Path path) {
    DriverManager.getConnection("jdbc:sqlite:" + path).withCloseable { connection ->
      connection.createStatement().withCloseable { statement ->
        statement.executeUpdate("create table METADATA (NAME text, VALUE text)")
        statement.executeUpdate("""insert into METADATA values
          ('attribution', 'Test tiles'), ('minzoom', '0'), ('maxzoom', '12'),
          ('center', '4.48,51.91,10'), ('bounds', '4.2,51.8,4.6,52.0'),
          ('json', '{"vector_layers":[{"id":"water"}]}')""")
        statement.executeUpdate("create table TILES (ZOOM_LEVEL int, TILE_COLUMN int, TILE_ROW int, TILE_DATA blob)")
        statement.executeUpdate("insert into TILES values (0, 0, 0, x'010203')")
      }
    }
  }
}
