/*
 * Copyright 2017, OpenRemote Inc.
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
package org.openremote.manager.rules.facade;

import java.time.Instant;
import java.time.LocalDateTime;
import java.util.List;
import org.openremote.manager.asset.AssetStorageService;
import org.openremote.manager.datapoint.AssetPredictedDatapointService;
import org.openremote.manager.rules.RulesEngineId;
import org.openremote.model.attribute.AttributeRef;
import org.openremote.model.datapoint.ValueDatapoint;
import org.openremote.model.datapoint.query.AssetDatapointQuery;
import org.openremote.model.rules.PredictedDatapoints;
import org.openremote.model.rules.Ruleset;

public class PredictedFacade<T extends Ruleset> extends PredictedDatapoints {

  protected final RulesEngineId<T> rulesEngineId;
  protected final AssetStorageService assetStorageService;
  protected final AssetPredictedDatapointService assetPredictedDatapointService;

  public PredictedFacade(
      RulesEngineId<T> rulesEngineId,
      AssetStorageService assetStorageService,
      AssetPredictedDatapointService assetPredictedDatapointService) {
    this.rulesEngineId = rulesEngineId;
    this.assetStorageService = assetStorageService;
    this.assetPredictedDatapointService = assetPredictedDatapointService;
  }

  @Override
  public ValueDatapoint<?>[] getValueDatapoints(
      AttributeRef attributeRef, AssetDatapointQuery query) {
    if (!FacadeHelper.doesRuleEngineScopeAllowAccess(
        rulesEngineId, attributeRef.getId(), assetStorageService)) {
      return new ValueDatapoint[0];
    }
    return assetPredictedDatapointService
        .queryDatapoints(attributeRef.getId(), attributeRef.getName(), query)
        .toArray(ValueDatapoint[]::new);
  }

  @Override
  public void updateValue(
      String assetId, String attributeName, Object value, LocalDateTime timestamp) {
    if (!FacadeHelper.doesRuleEngineScopeAllowAccess(rulesEngineId, assetId, assetStorageService)) {
      return;
    }
    assetPredictedDatapointService.updateValue(assetId, attributeName, value, timestamp);
  }

  @Override
  public void updateValue(AttributeRef attributeRef, Object value, LocalDateTime timestamp) {
    // No scope check here, it's already done in called method
    updateValue(attributeRef.getId(), attributeRef.getName(), value, timestamp);
  }

  @Override
  public void updateValues(
      String assetId, String attributeName, List<ValueDatapoint<?>> valuesAndTimestamps) {
    if (!FacadeHelper.doesRuleEngineScopeAllowAccess(rulesEngineId, assetId, assetStorageService)) {
      return;
    }
    assetPredictedDatapointService.updateValues(assetId, attributeName, valuesAndTimestamps);
  }

  @Override
  public void purgeValues(String assetId, String attributeName) {
    if (!FacadeHelper.doesRuleEngineScopeAllowAccess(rulesEngineId, assetId, assetStorageService)) {
      return;
    }
    assetPredictedDatapointService.purgeValues(assetId, attributeName);
  }

  @Override
  public void purgeValuesBefore(String assetId, String attributeName, Instant timestamp) {
    if (!FacadeHelper.doesRuleEngineScopeAllowAccess(rulesEngineId, assetId, assetStorageService)) {
      return;
    }
    assetPredictedDatapointService.purgeValuesBefore(assetId, attributeName, timestamp);
  }
}
