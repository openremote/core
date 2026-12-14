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

import com.google.common.collect.ImmutableList
import org.hibernate.type.BasicType
import org.hibernate.type.descriptor.java.JavaType
import org.hibernate.type.descriptor.jdbc.JdbcType
import org.openremote.model.attribute.Attribute
import org.openremote.model.attribute.AttributeMap
import org.openremote.model.provisioning.X509ProvisioningData
import org.openremote.model.value.ValueType
import spock.lang.Specification

class FlushEntityEventListenerTest extends Specification {

  def "A JSON value #description"() {
    given: "a property stored as JSON"
    def type = Stub(BasicType) {
      getJdbcType() >> Stub(JdbcType) { isJson() >> true }
      getJavaTypeDescriptor() >> Stub(JavaType) { getJavaType() >> Object }
    }

    expect: "the listener's verdict on the value and its loaded copy"
    FlushEntityEventListener.isUnchangedJson(type, value, loadedValue, new JsonFormatMapper(), null) == unchanged

    // spotless:off
    where: "JDK and library lists count as having no equals() of their own, as theirs compares their elements"
    description                                              | value                                   | loadedValue                             || unchanged
    "is unchanged while a JDK list stores the same JSON"     | [provisioningData("a")]                 | [provisioningData("a")]                 || true
    "is unchanged while a library list stores the same JSON" | ImmutableList.of(provisioningData("a")) | ImmutableList.of(provisioningData("a")) || true
    "is unchanged when only its key order differs"           | [a: 1, b: 2]                            | [b: 2, a: 1]                            || true
    "is unchanged while its arrays store the same JSON"      | [list: ["a", "b"] as Object[]]          | [list: ["a", "b"] as Object[]]          || true
    "is changed when its JSON differs"                       | [provisioningData("a")]                 | [provisioningData("b")]                 || false
    "keeps the verdict of its type's own equals()"           | attributes()                            | attributes()                            || false
    // spotless:on
  }

  protected static X509ProvisioningData provisioningData(String pem) {
    new X509ProvisioningData().setCACertPEM(pem)
  }

  protected static AttributeMap attributes() {
    new AttributeMap([new Attribute<>("json", ValueType.JSON, [list: ["a", "b"]])])
  }
}
