/*
 * Copyright 2022, OpenRemote Inc.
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
package org.openremote.container.persistence;

import com.fasterxml.jackson.core.JsonProcessingException;
import java.util.Arrays;
import org.hibernate.engine.spi.EntityEntry;
import org.hibernate.engine.spi.SessionImplementor;
import org.hibernate.event.internal.DefaultFlushEntityEventListener;
import org.hibernate.event.spi.FlushEntityEvent;
import org.hibernate.persister.entity.EntityPersister;
import org.hibernate.type.BasicType;
import org.hibernate.type.Type;
import org.hibernate.type.descriptor.WrapperOptions;
import org.hibernate.type.descriptor.java.JavaType;
import org.hibernate.type.format.FormatMapper;
import org.openremote.model.util.ValueUtil;

/**
 * This listener will only push the dirty properties through to the interceptor's onFlushDirty.
 *
 * <p>It also compares JSON properties by the JSON they are stored as, so a JSON value type needs no
 * {@code equals()}: Hibernate compares a JSON value with its loaded copy using {@code equals()},
 * which without value equality marks every loaded entity dirty and writes it back on flush. An
 * OpenRemote type that declares its own {@code equals()} keeps its verdict.
 *
 * <p>Unfortunately there are internal and private dependencies which makes extending not ideal but
 * it is fine for our use case.
 */
public class FlushEntityEventListener extends DefaultFlushEntityEventListener {

  @Override
  protected void dirtyCheck(FlushEntityEvent event) {
    super.dirtyCheck(event);

    int[] dirtyProperties = event.getDirtyProperties();
    EntityEntry entry = event.getEntityEntry();
    Object[] loadedState = entry.getLoadedState();
    if (dirtyProperties == null || dirtyProperties.length == 0 || loadedState == null) {
      return;
    }

    Type[] types = entry.getPersister().getPropertyTypes();
    Object[] values = event.getPropertyValues();
    SessionImplementor session = event.getSession();
    FormatMapper jsonMapper = session.getFactory().getSessionFactoryOptions().getJsonFormatMapper();
    int[] changedProperties =
        Arrays.stream(dirtyProperties)
            .filter(i -> !isUnchangedJson(types[i], values[i], loadedState[i], jsonMapper, session))
            .toArray();

    if (changedProperties.length != dirtyProperties.length) {
      event.setDirtyProperties(changedProperties);
    }
  }

  /**
   * Whether the property is stored as JSON, its value type has no OpenRemote {@code equals()}, and
   * the mapper that stores the values writes both as the same JSON.
   */
  @SuppressWarnings("unchecked")
  protected static boolean isUnchangedJson(
      Type type,
      Object value,
      Object loadedValue,
      FormatMapper jsonMapper,
      WrapperOptions options) {
    if (!(type instanceof BasicType<?> basicType) || !basicType.getJdbcType().isJson()) {
      return false;
    }
    if (value == null || loadedValue == null) {
      return value == loadedValue;
    }
    if (hasOpenRemoteEquals(value.getClass())) {
      return false;
    }

    JavaType<Object> javaType = (JavaType<Object>) basicType.getJavaTypeDescriptor();
    String json = jsonMapper.toString(value, javaType, options);
    String loadedJson = jsonMapper.toString(loadedValue, javaType, options);
    if (json.equals(loadedJson)) {
      return true;
    }
    try {
      // Object keys can serialize in a different order
      return ValueUtil.JSON.readTree(json).equals(ValueUtil.JSON.readTree(loadedJson));
    } catch (JsonProcessingException e) {
      return false;
    }
  }

  /**
   * Whether the class's {@code equals()} is declared in OpenRemote code. JDK and library classes do
   * not count, as their collections and maps compare their elements with {@code equals()}.
   */
  protected static boolean hasOpenRemoteEquals(Class<?> type) {
    try {
      Class<?> declaringClass = type.getMethod("equals", Object.class).getDeclaringClass();
      return declaringClass.getPackageName().startsWith("org.openremote.");
    } catch (NoSuchMethodException e) {
      return false;
    }
  }

  @Override
  protected boolean handleInterception(FlushEntityEvent event) {
    SessionImplementor session = event.getSession();
    final boolean intercepted = invokeInterceptor(session, event);

    // now we might need to recalculate the dirtyProperties array
    if (intercepted && event.isDirtyCheckPossible()) {
      dirtyCheck(event);
    }

    return intercepted;
  }

  protected boolean invokeInterceptor(SessionImplementor session, FlushEntityEvent event) {
    if (event.getDirtyProperties() == null) {
      return false;
    }
    EntityEntry entry = event.getEntityEntry();
    EntityPersister persister = entry.getPersister();
    Object entity = event.getEntity();
    final Object[] values = event.getPropertyValues();

    // Convert the values, properties names (old and new values)
    // and types to arrays that contains the dirty ones.
    int[] dirtyPropertiesIndexes = event.getDirtyProperties();
    int dirtyPropertiesLength = dirtyPropertiesIndexes.length;
    String[] dirtyPropertiesNames = new String[dirtyPropertiesLength];
    Object[] dirtyPropertiesValues = new Object[dirtyPropertiesLength];
    Object[] loadedPropertiesValues = new Object[dirtyPropertiesLength];
    Type[] dirtyPropertiesTypes = new Type[dirtyPropertiesLength];

    for (int i = 0; i < dirtyPropertiesLength; i++) {
      int dirtyPropertyIndex = dirtyPropertiesIndexes[i];
      dirtyPropertiesNames[i] = persister.getPropertyNames()[dirtyPropertyIndex];
      dirtyPropertiesValues[i] = values[dirtyPropertyIndex];
      dirtyPropertiesTypes[i] = persister.getPropertyTypes()[dirtyPropertyIndex];
      loadedPropertiesValues[i] = entry.getLoadedState()[dirtyPropertyIndex];
    }

    return session
        .getInterceptor()
        .onFlushDirty(
            entity,
            entry.getId(),
            dirtyPropertiesValues,
            loadedPropertiesValues,
            dirtyPropertiesNames,
            dirtyPropertiesTypes);
  }
}
