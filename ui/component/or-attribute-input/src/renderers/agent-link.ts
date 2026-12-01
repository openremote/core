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
import manager, { OREvent } from "@openremote/core";
import { type Agent, type AgentDescriptor, AssetModelUtil } from "@openremote/model";
import {
  type JsonFormsStateContext,
  getTemplateWrapper,
  type JsonFormsRendererRegistryEntry,
  type RankedTester,
  rankWith,
  and,
  type ControlProps,
  mapStateToControlProps,
  mapDispatchToControlProps,
  uiTypeIs,
  formatIs,
} from "@openremote/or-json-forms";
import type { OrVaadinComboBox } from "@openremote/or-vaadin-components/or-vaadin-combo-box";
import { html, type TemplateResult } from "lit";
import "@openremote/or-vaadin-components/or-vaadin-combo-box";
import { i18next } from "@openremote/or-translate";
import { live } from "lit/directives/live.js";
import { until } from "lit/directives/until.js";

/**
 * This function creates a short lived cache for loading the list of agents; this is useful when multiple instances
 * of this control are used in a single UI
 */
let agents: Agent[] | undefined;
let loadingPromise: Promise<Agent[]> | undefined;
let subscribed = false;
const timeout = 2000;
const changeListeners = new Set<() => void>();

/**
 * Calls the listener whenever the agents of {@link loadAgents} may have changed, until the returned function is
 * called. Agents are only watched once they have been loaded.
 */
export function addAgentsChangedListener(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

function onAgentsChanged() {
  agents = undefined;
  loadingPromise = undefined;
  changeListeners.forEach((listener) => listener());
}

export function loadAgents(): PromiseLike<Agent[]> {
  if (agents) {
    return Promise.resolve(agents);
  }

  if (loadingPromise) {
    return loadingPromise;
  }

  if (!subscribed) {
    manager.addListener((ev: OREvent) => {
      switch (ev) {
        case OREvent.DISPLAY_REALM_CHANGED:
          onAgentsChanged();
          break;
      }
    });

    manager.events!.subscribeAssetEvents(undefined, false, (assetEvent) => {
      if (assetEvent.asset && assetEvent.asset.type!.endsWith("Agent")) {
        onAgentsChanged();
      }
    });

    subscribed = true;
  }

  loadingPromise = manager.rest.api.AssetResource.queryAssets({
    realm: {
      name: manager.displayRealm,
    },
    types: ["Agent"],
    select: {
      attributes: [],
    },
  })
    .then((response) => response.data as Agent[])
    .then((agnts) => {
      agents = agnts;
      return agnts;
    });

  return loadingPromise;
}

/**
 * Picks one of the agents, disabled while they are loading or there are none. A combo box rather than a select, so
 * the list can be filtered and the agent id copied out of the field.
 */
export function getAgentPickerTemplate(
  agents: Agent[] | undefined,
  value: unknown,
  onChange: (agent: Agent | undefined) => void,
  errorMessage = ""
): TemplateResult {
  return html`
    <or-vaadin-combo-box
      required
      class="agent-id-picker"
      placeholder=${i18next.t("selectAgent")}
      ?disabled=${!agents?.length}
      ?invalid=${!!errorMessage}
      error-message=${errorMessage}
      .items=${agents?.map((agent) => ({ value: agent.id, label: agent.name + " (" + agent.id + ")" })) ?? []}
      .value=${live(value ?? "")}
      @change=${(ev: Event) => {
        const id = (ev.currentTarget as OrVaadinComboBox).value;
        onChange(agents?.find((agent) => agent.id === id));
      }}
    >
      <or-translate slot="label" value="agentId"></or-translate>
    </or-vaadin-combo-box>
  `;
}

const agentIdTester: RankedTester = rankWith(6, and(uiTypeIs("Control"), formatIs("or-agent-id")));
const agentIdRenderer = (state: JsonFormsStateContext, props: ControlProps) => {
  props = {
    ...props,
    ...mapStateToControlProps({ jsonforms: { ...state } }, props),
    ...mapDispatchToControlProps(state.dispatch),
  };

  const onAgentChanged = (agent: Agent | undefined) => {
    if (!agents) {
      return;
    }

    if (agent) {
      const newAgentDescriptor = AssetModelUtil.getAssetDescriptor(agent.type) as AgentDescriptor;
      if (newAgentDescriptor) {
        props.handleChange("", {
          id: agent.id,
          type: newAgentDescriptor.agentLinkType,
        });
      }
    }
  };

  const template = html`
    <style>
      .agent-id-picker {
        min-width: 300px;
        max-width: 600px;
        width: 100%;
      }
    </style>
    ${until(
      loadAgents().then((agents) => getAgentPickerTemplate(agents, props.data, onAgentChanged)),
      getAgentPickerTemplate(undefined, props.data, onAgentChanged)
    )}
  `;

  return getTemplateWrapper(template, undefined);
};

export const agentIdRendererRegistryEntry: JsonFormsRendererRegistryEntry = {
  tester: agentIdTester,
  renderer: agentIdRenderer,
};
