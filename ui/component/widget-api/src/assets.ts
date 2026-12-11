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
import manager from "@openremote/core";
import type { Asset, AssetQuery, Attribute, AttributeRef } from "@openremote/model";
import { isAxiosError } from "@openremote/rest";

/**
 * Queries assets in the realm the app shows. A network error or timeout is thrown as an error whose message is a
 * translation key a widget can show; any other error is logged and gives no assets.
 */
export async function queryAssets(query: AssetQuery): Promise<Asset[]> {
  try {
    const response = await manager.rest.api.AssetResource.queryAssets({
      ...query,
      realm: { name: manager.displayRealm },
    });
    return response.data;
  } catch (e) {
    console.error(e);
    if (isAxiosError(e) && e.message === "Network Error") {
      throw new Error("youAreOffline");
    }
    if (isAxiosError(e) && e.code === "ECONNABORTED") {
      throw new Error("noAttributeDataTimeout");
    }
    return [];
  }
}

/** Fetches the assets the attribute refs point at, each with only the referenced attributes. */
export function queryAssetsByAttributeRefs(attributeRefs: AttributeRef[]): Promise<Asset[]> {
  return queryAssets({
    ids: attributeRefs.map((ref) => ref.id!),
    select: { attributes: attributeRefs.map((ref) => ref.name!) },
  });
}

/**
 * Pairs each attribute ref with the index of its asset in `assets` and the attribute. A ref whose attribute is missing
 * gets index -1 and an attribute with only its name, so a widget can still list it.
 */
export function getAssetAttributes(assets: Asset[], attributeRefs: AttributeRef[]): [number, Attribute<unknown>][] {
  return attributeRefs.map((ref) => {
    const assetIndex = assets.findIndex((asset) => asset.id === ref.id);
    const attribute = assets[assetIndex]?.attributes?.[ref.name!];
    return attribute ? [assetIndex, attribute] : [-1, { name: ref.name }];
  });
}
