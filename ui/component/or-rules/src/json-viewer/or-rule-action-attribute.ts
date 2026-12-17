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
import { css, html, type PropertyValues, type TemplateResult } from "lit";
import { OrElement } from "@openremote/or-element";
import { customElement, property, state } from "lit/decorators.js";
import { getAssetIdsFromQuery, getAssetTypeFromQuery, type RulesConfig } from "../index";
import {
  type Asset,
  AssetModelUtil,
  type AssetQuery,
  AssetQueryMatch,
  type AssetTypeInfo,
  type RuleActionUpdateAttribute,
  type RuleActionWriteAttribute,
  WellknownValueTypes,
} from "@openremote/model";
import { Util } from "@openremote/core";
import "@openremote/or-attribute-input";
import { InputType } from "@openremote/or-mwc-components/or-mwc-input";
import { i18next, translate } from "@openremote/or-translate";
import { OrRulesJsonRuleChangedEvent } from "./or-rule-json-viewer";
import type { OrAttributeInputChangedEvent } from "@openremote/or-attribute-input";
import { ifDefined } from "lit/directives/if-defined.js";
import { when } from "lit/directives/when.js";
import type {
  ComboBoxDataProvider,
  ComboBoxDataProviderCallback,
  ComboBoxDataProviderParams,
  OrVaadinComboBox,
} from "@openremote/or-vaadin-components/or-vaadin-combo-box";
import debounce from "lodash.debounce";

// language=CSS
const style = css`
  :host {
    display: flex;
    align-items: center;

    flex-wrap: wrap;
  }

  :host > * {
    margin: 0 3px 6px;
  }

  .min-width {
    flex: 0 0 240px;
  }
`;

@customElement("or-rule-action-attribute")
export class OrRuleActionAttribute extends translate(i18next)(OrElement) {
  static get styles() {
    return style;
  }

  @property({ type: Object, attribute: false })
  public action!: RuleActionWriteAttribute | RuleActionUpdateAttribute;

  @property({ type: Object, attribute: false })
  public targetTypeMap?: [string, string?][];

  public readonly?: boolean;

  @property({ type: Object })
  public config?: RulesConfig;

  @property({ type: Object })
  public assetInfos?: AssetTypeInfo[];

  @property({ type: Object })
  public assetProvider!: (type: string, query?: AssetQuery) => Promise<Asset[] | undefined>;

  @state()
  protected _cache?: { query: AssetQuery; assets: Asset[] };

  @state()
  protected _selected?: Asset;

  protected _loading = false;

  public shouldUpdate(changedProps: PropertyValues): boolean {
    if (changedProps.has("action")) {
      this._cache = undefined;
    }
    return super.shouldUpdate(changedProps);
  }

  public refresh() {
    // Clear assets
    this._cache = undefined;
  }

  protected _getAssetType() {
    if (!this.action.target) {
      return;
    }
    const query = this.action.target.assets
      ? this.action.target.assets
      : this.action.target.matchedAssets
        ? this.action.target.matchedAssets
        : undefined;
    return query ? getAssetTypeFromQuery(query) : undefined;
  }

  protected _assetDataProvider: ComboBoxDataProvider<{ value: any; label: string }> = debounce(
    (params: ComboBoxDataProviderParams, callback: ComboBoxDataProviderCallback<{ value: any; label: string }>) => {
      const query = this.action.target?.assets ?? this.action?.target?.matchedAssets;
      const assetType = getAssetTypeFromQuery(query);
      const ids = getAssetIdsFromQuery(query);
      const idValue = ids && ids.length > 0 ? ids[0] : "*";
      console.debug(`Searching for ${assetType} assets with filter '${params.filter}'...`);
      this.loadAssets(assetType!, params.filter, idValue).finally(() => {
        const assets = this._cache?.assets ?? [];
        const filtered = assets.filter((a) => a.name?.toLowerCase().includes(params.filter.toLowerCase()));
        callback(
          filtered.map((a) => ({ value: a.id, label: a.name! })),
          filtered.length
        );
      });
    },
    500
  );

  protected render() {
    if (!this.action.target) {
      return html``;
    }

    const assetType = this._getAssetType();

    if (!assetType) {
      return html``;
    }

    const query = this.action.target.assets
      ? this.action.target.assets
      : this.action.target.matchedAssets
        ? this.action.target.matchedAssets
        : undefined;
    const assetDescriptor = this.assetInfos
      ? this.assetInfos.find((assetTypeInfo) => assetTypeInfo.assetDescriptor!.name === assetType)
      : undefined;
    const assetIds = getAssetIdsFromQuery(query);

    if (!assetDescriptor) {
      return html``;
    }

    if (!this._cache && !this._loading) {
      this.loadAssets(assetType, undefined, assetIds?.[0]);
    }

    // TODO: Add multiselect support
    const idValue = assetIds?.[0] ?? "*";
    const idOptions: { value: any; label: string }[] = [{ value: "*", label: i18next.t("matched") }];
    const assets: Asset[] = this._cache ? this._cache.assets : [];

    return html`
      <!-- Show SELECT input with 'loading' until the assets are retrieved -->
      ${when(
        !this._cache || this._loading,
        () => html`
          <or-vaadin-combo-box id="matchSelect" class="min-width" readonly>
            <or-translate slot="label" value="loading"></or-translate>
          </or-vaadin-combo-box>
        `,
        () => {
          assets.forEach((a) => idOptions.push({ value: a.id!, label: a.name! }));

          // Get selected asset and its descriptors
          const asset = idValue && idValue !== "*" ? this._cache!.assets.find((a) => a.id === idValue) : undefined;
          const descriptors = AssetModelUtil.getAttributeAndValueDescriptors(
            assetType,
            this.action.attributeName,
            asset && asset.attributes && this.action.attributeName
              ? asset.attributes[this.action.attributeName]
              : undefined
          );

          // Only RW attributes can be used in actions
          let attributes: { value: any; label: string }[] = [];
          if (asset && asset.attributes) {
            attributes = Object.values(asset.attributes).map((attr) => {
              const label = Util.getAttributeLabel(attr, descriptors[0], assetType, false);
              return { value: attr.name!, label };
            });
          } else if (assetDescriptor) {
            const assetTypeInfo = AssetModelUtil.getAssetTypeInfo(assetDescriptor);

            attributes =
              !assetTypeInfo || !assetTypeInfo.attributeDescriptors
                ? []
                : assetTypeInfo.attributeDescriptors.map((ad) => {
                    const label = Util.getAttributeLabel(ad, descriptors[0], assetType, false);
                    return { value: ad.name!, label };
                  });
          }

          attributes.sort(Util.sortByString((attr) => attr.label));
          let attributeInput: TemplateResult | undefined;
          if (this.action.attributeName) {
            const label =
              descriptors[1] && descriptors[1].name === WellknownValueTypes.BOOLEAN ? "" : i18next.t("value");
            let inputType;
            if (descriptors[0]?.format?.asSlider) inputType = InputType.NUMBER;
            attributeInput = html`<or-attribute-input
              ?compact=${descriptors[1] && descriptors[1].name === WellknownValueTypes.GEOJSONPOINT}
              .inputType="${ifDefined(inputType)}"
              @or-attribute-input-changed="${(ev: OrAttributeInputChangedEvent) => this.setActionAttributeValue(ev.detail.value)}"
              .customProvider="${this.config?.inputProvider}"
              .label="${label}"
              .assetType="${assetType}"
              .attributeDescriptor="${descriptors[0]}"
              .attributeValueDescriptor="${descriptors[1]}"
              .value="${this.action.value}"
              .readonly="${this.readonly || false}"
            ></or-attribute-input>`;
          }

          return html`
            ${when(
              idOptions.length >= 100,
              () => html`
                <or-vaadin-combo-box
                  id="matchSelect"
                  class="min-width"
                  value=${idValue}
                  ?readonly=${this.readonly}
                  .filteredItems=${idOptions}
                  .dataProvider=${this._assetDataProvider}
                  @change=${(ev: Event) => (this._assetId = (ev.currentTarget as OrVaadinComboBox).value)}
                >
                  <or-translate slot="label" value="asset"></or-translate>
                </or-vaadin-combo-box>
              `,
              () => html`
                <or-vaadin-combo-box
                  id="matchSelect"
                  class="min-width"
                  .items=${idOptions}
                  value=${idValue}
                  ?readonly=${this.readonly}
                  @change=${(ev: Event) => (this._assetId = (ev.currentTarget as OrVaadinComboBox).value)}
                >
                  <or-translate slot="label" value="asset"></or-translate>
                </or-vaadin-combo-box>
              `
            )}
            ${when(
              attributes.length > 0,
              () => html`
                <or-vaadin-combo-box
                  id="attributeSelect"
                  class="min-width"
                  ?readonly=${this.readonly}
                  .items=${attributes}
                  value=${this.action.attributeName}
                  @change=${(ev: Event) => this.setActionAttributeName((ev.currentTarget as OrVaadinComboBox).value)}
                >
                  <or-translate slot="label" value="attribute"></or-translate>
                </or-vaadin-combo-box>
                ${attributeInput}
              `,
              () => html` <or-translate value="No attributes with write permission"></or-translate> `
            )}
          `;
        }
      )}
    `;
  }

  protected set _assetId(assetId: string | undefined) {
    const assetType = this._getAssetType();

    if (!assetId || assetId === "*") {
      this.action.target!.assets = undefined;
      this.action.target = {
        matchedAssets: {
          types: [assetType || ""],
        },
      };
    } else {
      this._selected = this._cache?.assets?.find((a) => a.id === assetId);
      this.action.target!.matchedAssets = undefined;
      this.action.target = {
        assets: {
          ids: [assetId],
          types: [assetType || ""],
        },
      };
    }

    this.dispatchEvent(new OrRulesJsonRuleChangedEvent());
    this.requestUpdate();
  }

  protected setActionAttributeName(name: string | undefined) {
    this.action.attributeName = name;
    this.action.value = undefined;
    this.dispatchEvent(new OrRulesJsonRuleChangedEvent());
    this.requestUpdate();
  }

  protected setActionAttributeValue(value: any) {
    this.action.value = value;
    this.dispatchEvent(new OrRulesJsonRuleChangedEvent());
    this.requestUpdate();
  }

  /**
   * Fetches assets using the {@link assetProvider} from the parent component.
   * This is often linked to the OpenRemote HTTP API to request assets from using an {@link AssetQuery} object.
   * @param type - The asset type name to filter by
   * @param search - The asset name to filter by (acts as a search)
   * @param idValue - Selected asset ID to query along
   * @protected
   */
  protected async loadAssets(type: string, search?: string, idValue?: string): Promise<Asset[] | undefined> {
    const promises: Promise<Asset[] | undefined>[] = [];

    const query: AssetQuery = { limit: 100 };
    if (search) {
      query.names ??= [];
      query.names.push({ predicateType: "string", match: AssetQueryMatch.CONTAINS, value: search });
    }
    // If the cache contains assets from the same query, don't send HTTP request again
    const isQueryCached = this._cache?.query && Util.objectsEqual(this._cache.query, query, true);
    if (!this._loading && !isQueryCached) {
      this._loading = true;

      // Use assetProvider from the parent component to retrieve assets using HTTP
      promises.push(this.assetProvider(type, { ...query }));

      // When idValue is present, it should also be fetched alongside the other assets
      if (idValue && idValue !== "*") {
        promises.push(this.assetProvider(type, { ids: [idValue] }));
      }

      // Start retrieving assets through the assetProvider
      const responses = await Promise.all(promises);
      this._loading = false;

      // Only update the state when we retrieve new assets
      const assets = responses.filter((value) => !!value).flat();
      const cachedIds = this._cache?.assets.map((asset) => asset.id) ?? [];
      this._cache = {
        query,
        assets: [...(this._cache?.assets ?? []), ...(assets?.filter((a) => !cachedIds.includes(a.id)) ?? [])],
      };
      return assets;
    }
    return this._cache?.assets;
  }
}
