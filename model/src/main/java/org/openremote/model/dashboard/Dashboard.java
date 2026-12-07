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
package org.openremote.model.dashboard;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.persistence.*;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.time.Instant;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;
import org.openremote.model.util.HibernateUniqueIdentifierType;

@Entity
@Table(name = "DASHBOARD")
@Schema(
    description =
        "Realm-scoped Manager dashboard with ownership, access policy, and a screen/widget template.")
public class Dashboard {

  @Id
  @HibernateUniqueIdentifierType
  @Column(name = "ID", length = 22, columnDefinition = "char(22)")
  protected String id;

  @Column(
      name = "CREATED_ON",
      updatable = false,
      nullable = false,
      columnDefinition = "TIMESTAMP WITH TIME ZONE")
  @org.hibernate.annotations.CreationTimestamp
  protected Instant createdOn;

  @NotBlank(message = "{Dashboard.realm.NotBlank}") @Size(min = 1, max = 255, message = "{Asset.realm.Size}") @Column(name = "REALM", nullable = false, updatable = false)
  protected String realm;

  @Version
  @Column(name = "VERSION", nullable = false)
  protected Long version;

  @Column(name = "OWNER_ID", nullable = false)
  protected String ownerId;

  @Column(name = "ACCESS", nullable = false)
  protected DashboardAccess access;

  @NotBlank(message = "{Dashboard.displayName.NotBlank}") @Column(name = "DISPLAY_NAME", nullable = false)
  protected String displayName;

  @NotNull(message = "{Dashboard.template.NotNull}") @Column(name = "TEMPLATE", nullable = false)
  @JdbcTypeCode(SqlTypes.JSON)
  @Valid protected DashboardTemplate template;

  /* ----------------------------- */

  public Dashboard() {}

  public Dashboard(
      String realm, String displayName, DashboardScreenPreset[] screenPresets, String ownerId) {
    this.realm = realm;
    this.template = new DashboardTemplate(screenPresets);
    this.displayName = displayName;
    this.access = DashboardAccess.SHARED;
    this.ownerId = ownerId;
  }

  public Dashboard setId(String id) {
    this.id = id;
    return this;
  }

  public Dashboard setCreatedOn(Instant createdOn) {
    this.createdOn = createdOn;
    return this;
  }

  public Dashboard setRealm(String realm) {
    this.realm = realm;
    return this;
  }

  public Dashboard setVersion(long version) {
    this.version = version;
    return this;
  }

  public Dashboard setOwnerId(String ownerId) {
    this.ownerId = ownerId;
    return this;
  }

  public Dashboard setAccess(DashboardAccess access) {
    this.access = access;
    return this;
  }

  public Dashboard setDisplayName(String displayName) {
    this.displayName = displayName;
    return this;
  }

  public Dashboard setTemplate(@Valid DashboardTemplate template) {
    this.template = template;
    return this;
  }

  public String getId() {
    return this.id;
  }

  public Instant getCreatedOn() {
    return this.createdOn;
  }

  public String getRealm() {
    return this.realm;
  }

  public Long getVersion() {
    return this.version;
  }

  public String getOwnerId() {
    return this.ownerId;
  }

  public DashboardAccess getAccess() {
    return this.access;
  }

  public String getDisplayName() {
    return this.displayName;
  }

  public DashboardTemplate getTemplate() {
    return this.template;
  }
}
