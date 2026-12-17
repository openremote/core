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
package org.openremote.container.persistence

import com.fasterxml.jackson.annotation.JsonIgnore
import com.google.common.collect.ImmutableList
import org.hibernate.type.BasicType
import org.hibernate.type.descriptor.java.JavaType
import org.hibernate.type.descriptor.jdbc.JdbcType
import org.openremote.model.provisioning.X509ProvisioningData
import spock.lang.Specification

class FlushEntityEventListenerTest extends Specification {

  def "A JSON value #description"() {
    expect: "the listener's verdict on the value and its loaded copy"
    FlushEntityEventListener.isUnchangedJson(jsonType(), value, loadedValue, new JsonFormatMapper(), null) == unchanged

    // spotless:off
    where:
    description                                    | value                                                | loadedValue                                          || unchanged
    "is unchanged when only its key order differs" | [a: provisioningData("a"), b: provisioningData("b")] | [b: provisioningData("b"), a: provisioningData("a")] || true
    "is changed when its JSON differs"             | [provisioningData("a")]                              | [provisioningData("b")]                              || false
    "is changed when it fills an empty column"     | provisioningData("a")                                | null                                                 || false
    "is changed when it is cleared"                | null                                                 | provisioningData("a")                                || false
    // spotless:on
  }

  def "An equals() declared #declaredIn #outcome"() {
    given: "a property stored as JSON"
    def type = jsonType()
    def mapper = new JsonFormatMapper()

    expect: "the value to store the same JSON as its loaded copy, while its equals() reports a change"
    mapper.toString(value, type.javaTypeDescriptor, null) == mapper.toString(loadedValue, type.javaTypeDescriptor, null)
    !Objects.equals(value, loadedValue)

    and: "the listener to keep that verdict only when OpenRemote code declares the equals()"
    FlushEntityEventListener.isUnchangedJson(type, value, loadedValue, mapper, null) == unchanged

    // spotless:off
    where:
    declaredIn                    | value                                   | loadedValue                             || unchanged
    "in OpenRemote code"          | new Revision(name: "a", revision: 1)    | new Revision(name: "a", revision: 2)    || false
    "in an OpenRemote superclass" | new SubRevision(name: "a", revision: 1) | new SubRevision(name: "a", revision: 2) || false
    "only by Object"              | provisioningData("a")                   | provisioningData("a")                   || true
    "in the JDK"                  | [list: ["a", "b"] as Object[]]          | [list: ["a", "b"] as Object[]]          || true
    "in a JDK superclass"         | settings(provisioningData("a"))         | settings(provisioningData("a"))         || true
    "in a library"                | ImmutableList.of(provisioningData("a")) | ImmutableList.of(provisioningData("a")) || true

    outcome = unchanged ? "gives way to the same stored JSON" : "keeps its verdict that the value changed"
    // spotless:on
  }

  /** A property type that stores its values as JSON */
  protected BasicType jsonType() {
    Stub(BasicType) {
      getJdbcType() >> Stub(JdbcType) { isJson() >> true }
      getJavaTypeDescriptor() >> Stub(JavaType) { getJavaType() >> Object }
    }
  }

  protected static X509ProvisioningData provisioningData(String pem) {
    new X509ProvisioningData().setCACertPEM(pem)
  }

  protected static Settings settings(Object value) {
    def settings = new Settings()
    settings.put("value", value)
    settings
  }

  /** Stores only its name, while its equals() also compares its revision */
  static class Revision {
    String name
    @JsonIgnore
    int revision

    @Override
    boolean equals(Object other) {
      other instanceof Revision && other.name == name && other.revision == revision
    }

    @Override
    int hashCode() {
      Objects.hash(name, revision)
    }
  }

  static class SubRevision extends Revision {}

  /** Inherits its equals() from the JDK */
  static class Settings extends LinkedHashMap<String, Object> {}
}
