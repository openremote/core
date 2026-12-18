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
import { html, render, type TemplateResult } from "lit";
import { createRef, ref, type Ref } from "lit/directives/ref.js";
import { live } from "lit/directives/live.js";
import manager, { Util } from "@openremote/core";
import {
  AssetModelUtil,
  ConfigurationTemplateImportFailure,
  WellknownMetaItems,
  WellknownValueTypes,
  type Agent,
  type AgentDescriptor,
  type Asset,
  type Attribute,
  type ConfigurationTemplateImportFailureLocation,
  type ConfigurationTemplateImportPreview,
  type ValueConstraint,
  type ValueFormat,
} from "@openremote/model";
import {
  addAgentsChangedListener,
  getAgentOptions,
  jsonFormsAttributeRenderers,
  loadAgents,
} from "@openremote/or-attribute-input";
import { i18next } from "@openremote/or-translate";
import "@openremote/or-icon";
import "@openremote/or-translate";
import type { OrIcon } from "@openremote/or-icon";
import "@openremote/or-vaadin-components/or-vaadin-badge";
import "@openremote/or-vaadin-components/or-vaadin-button";
import "@openremote/or-vaadin-components/or-vaadin-checkbox";
import "@openremote/or-vaadin-components/or-vaadin-dialog";
import "@openremote/or-vaadin-components/or-vaadin-select";
import "@openremote/or-vaadin-components/or-vaadin-text-field";
import type { OrVaadinButton } from "@openremote/or-vaadin-components/or-vaadin-button";
import type { OrVaadinCheckbox } from "@openremote/or-vaadin-components/or-vaadin-checkbox";
import { showDialog, type OrVaadinDialog } from "@openremote/or-vaadin-components/or-vaadin-dialog";
import {
  getConfirmDialogContent,
  showConfirmDialog,
  showErrorDialog,
} from "@openremote/or-vaadin-components/or-vaadin-confirm-dialog";
import { showSnackbar } from "@openremote/or-mwc-components/or-mwc-snackbar";

export type AssetAttributes = { [index: string]: Attribute<any> };

/** A configuration item of an attribute as the rows show it. */
interface ConfigurationItemView {
  label: string;
  /** The value in short, if it has one. */
  value?: string;
  /** The value as formatted JSON, for a value that is an object. */
  json?: string;
}

/** The part of a JSON schema that the dialogs read. */
interface ParameterSchema {
  title?: string;
  i18n?: string;
  required?: string[];
  properties?: { [property: string]: ParameterSchema & { templateParameter?: boolean } };
  definitions?: { [name: string]: ParameterSchema };
}

/**
 * A field of an agent link that the agent link schema marks as a template parameter. Fields of the same agent link
 * type holding the same value share one parameter, which applies its value to all of their attributes.
 */
interface SharedParameter {
  property: string;
  schema: ParameterSchema;
  required: boolean;
  /** The value the template holds, which the parameter starts with. */
  templateValue: unknown;
  value: unknown;
  valid: boolean;
  attributes: Attribute<any>[];
  /** The data of the JSON Forms input, kept so that a dialog update does not reset it. */
  data?: { [property: string]: unknown };
}

/** The shared parameters of one agent link type. */
interface ParameterGroup {
  linkType: string;
  title: string;
  parameters: SharedParameter[];
}

const DIALOG_WIDTH = "550px";

// language=CSS
const dialogStyle = html`
  <style>
    .ac-body {
      display: flex;
      flex-direction: column;
      gap: var(--lumo-space-s);
    }
    .ac-card {
      display: flex;
      flex-direction: column;
      gap: var(--lumo-space-m);
      background-color: var(--lumo-base-color);
      border-radius: var(--lumo-border-radius-m);
      padding: var(--lumo-space-m);
    }
    .ac-card-title {
      font-size: var(--lumo-font-size-l);
      font-weight: 600;
      color: var(--lumo-body-text-color);
    }
    .ac-select-all {
      padding-inline-start: var(--lumo-space-m);
    }
    .ac-rows {
      display: flex;
      flex-direction: column;
      gap: var(--lumo-space-s);
    }
    .ac-row {
      display: flex;
      flex-direction: column;
      gap: var(--lumo-space-xs);
      background-color: var(--lumo-contrast-10pct);
      border-radius: var(--lumo-border-radius-m);
      padding: var(--lumo-space-s) var(--lumo-space-m);
    }
    .ac-row-header {
      display: flex;
      align-items: center;
      gap: var(--lumo-space-s);
      cursor: pointer;
    }
    .ac-row-header .ac-expander {
      flex: none;
      margin-left: auto;
    }
    .ac-row-header > or-vaadin-checkbox,
    .ac-row-header > or-vaadin-checkbox::part(label) {
      min-width: 0;
    }
    .ac-name {
      display: flex;
      gap: 0.25em;
      min-width: 0;
    }
    .ac-name-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .ac-name-type {
      flex: none;
      white-space: nowrap;
    }
    .ac-row-header > or-icon {
      flex: none;
      --or-icon-width: 20px;
      --or-icon-height: 20px;
      --or-icon-fill: var(--lumo-secondary-text-color);
    }
    .ac-row-details {
      display: none;
      flex-direction: column;
      gap: var(--lumo-space-xs);
      padding-bottom: var(--lumo-space-s);
    }
    .ac-expanded > .ac-row-details {
      display: flex;
    }
    .ac-item {
      display: flex;
      flex-direction: column;
      gap: var(--lumo-space-xs);
      min-width: 0;
      background-color: var(--lumo-base-color);
      border-radius: var(--lumo-border-radius-s);
      padding: var(--lumo-space-s) var(--lumo-space-m);
    }
    .ac-item-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--lumo-space-s);
    }
    .ac-item-label {
      color: var(--lumo-tertiary-text-color);
    }
    .ac-item-json {
      display: none;
      max-height: 240px;
      margin: 0;
      overflow: auto;
      padding: var(--lumo-space-s);
      background-color: var(--lumo-contrast-5pct);
      border-radius: var(--lumo-border-radius-s);
      font-size: var(--lumo-font-size-s);
    }
    .ac-json-shown > .ac-item-json {
      display: block;
    }
    .ac-item-value {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--lumo-body-text-color);
    }
    .ac-file-name {
      color: var(--lumo-tertiary-text-color);
    }
    .ac-placeholder {
      color: var(--lumo-disabled-text-color);
    }
    .ac-file-row {
      display: flex;
      align-items: center;
      gap: var(--lumo-space-s);
    }
    .ac-alert {
      display: flex;
      align-items: center;
      gap: var(--lumo-space-m);
      background-color: var(--lumo-error-color-10pct);
      border-radius: var(--lumo-border-radius-m);
      padding: var(--lumo-space-m);
      color: var(--lumo-body-text-color);
    }
    .ac-alert or-icon {
      flex: 0 0 auto;
    }
    .ac-dialog-header {
      display: flex;
      align-items: center;
      gap: var(--lumo-space-s);
      width: 100%;
    }
    .ac-dialog-header h2 {
      flex: 1;
      margin: 0;
      font-size: var(--lumo-font-size-xl);
      font-weight: 600;
      color: var(--lumo-header-text-color);
    }
    .ac-dialog-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      width: 100%;
    }
    .ac-group {
      display: flex;
      flex-direction: column;
      gap: var(--lumo-space-m);
      background-color: var(--lumo-contrast-5pct);
      border-radius: var(--lumo-border-radius-l);
      padding: var(--lumo-space-m);
    }
    .ac-group-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: var(--lumo-font-size-l);
      font-weight: 600;
      color: var(--lumo-body-text-color);
      cursor: pointer;
    }
    .ac-group-details {
      display: none;
      flex-direction: column;
      gap: var(--lumo-space-s);
    }
    .ac-expanded > .ac-group-details {
      display: flex;
    }
    .ac-parameter {
      display: flex;
      flex-direction: column;
      gap: var(--lumo-space-s);
      background-color: var(--lumo-base-color);
      border-radius: var(--lumo-border-radius-m);
      padding: var(--lumo-space-m);
    }
    .ac-parameter or-vaadin-select {
      width: 100%;
    }
    .ac-parameter-header {
      display: flex;
      align-items: center;
      gap: var(--lumo-space-xs);
    }
    .ac-parameter:is(.ac-overflow, .ac-expanded) > .ac-parameter-header {
      cursor: pointer;
    }
    .ac-parameter-header > .ac-counter,
    .ac-parameter-header > .ac-expander {
      flex: none;
    }
    /* Hidden rather than removed, so that showing it leaves the width of the attributes as measured */
    .ac-parameter:not(.ac-overflow, .ac-expanded) > .ac-parameter-header > .ac-expander {
      visibility: hidden;
    }
    .ac-parameter.ac-expanded > .ac-parameter-header > .ac-counter {
      display: none;
    }
    .ac-parameter.ac-expanded > .ac-parameter-header {
      align-items: flex-start;
    }
    .ac-badges {
      display: flex;
      flex: 1;
      min-width: 0;
      gap: var(--lumo-space-xs);
      overflow: hidden;
    }
    .ac-badges > or-vaadin-badge {
      flex: none;
    }
    .ac-parameter.ac-expanded .ac-badges {
      flex-wrap: wrap;
    }
  </style>
`;

/** Configuration items that stay with an asset rather than travel in a template, as they grant access or link attributes. */
const ASSET_BOUND_META_ITEMS: string[] = [
  WellknownMetaItems.ACCESSPUBLICREAD,
  WellknownMetaItems.ACCESSPUBLICWRITE,
  WellknownMetaItems.ACCESSRESTRICTEDREAD,
  WellknownMetaItems.ACCESSRESTRICTEDWRITE,
  WellknownMetaItems.ATTRIBUTELINKS,
];

/** The configuration items of an attribute that a template holds. */
function getTemplateMeta(attribute: Attribute<any> | undefined): { [name: string]: unknown } {
  return Object.fromEntries(
    Object.entries(attribute?.meta || {}).filter(([name]) => !ASSET_BOUND_META_ITEMS.includes(name))
  );
}

/**
 * The attributes holding configuration items for a template, which are the attributes that can be exported. Attributes
 * that the asset type does not define are left out, so a configuration to reuse belongs in an asset type.
 */
export function getConfigurableAttributes(asset: Asset): Attribute<any>[] {
  return Object.entries(asset.attributes || {})
    .filter(([name]) => !!AssetModelUtil.getAttributeDescriptor(name, asset.type!))
    .filter(([, attribute]) => Object.keys(getTemplateMeta(attribute)).length > 0)
    .map(([name, attribute]) => ({ ...attribute, name }))
    .sort(Util.sortByString((attribute) => attribute.name!.toUpperCase()));
}

/** Lets the user pick the attributes to export, then downloads the configuration template. */
export function showExportConfigurationTemplateDialog(host: Node, asset: Asset) {
  const attributes = getConfigurableAttributes(asset);

  if (attributes.length === 0) {
    showSnackbar(undefined, "configurationTemplate.nothingToExport");
    return;
  }

  const selected = new Set<string>(attributes.map((attribute) => attribute.name!));
  let templateName = `${asset.name}-configuration-template.json`;
  const dialog: Ref<OrVaadinDialog> = createRef();

  // Renders the dialog again into the container that showDialog made for it
  const update = () => {
    if (dialog.value?.parentElement) {
      render(getDialogTemplate(), dialog.value.parentElement);
    }
  };

  const onToggle = (names: string[], checked: boolean) => {
    names.forEach((name) => (checked ? selected.add(name) : selected.delete(name)));
    update();
  };

  const onTemplateNameChange = (name: string) => {
    templateName = name;
    update();
  };

  const getDialogTemplate = () => html`
    <or-vaadin-dialog ${ref(dialog)} width=${DIALOG_WIDTH}>
      ${dialogStyle} ${getHeaderTemplate("configurationTemplate.exportHeading", () => dialog.value?.close())}
      <div class="ac-body">
        <or-translate value="configurationTemplate.exportDescription"></or-translate>
        <div class="ac-card">
          <or-vaadin-text-field
            label=${i18next.t("configurationTemplate.templateName")}
            value=${templateName}
            @value-changed=${(ev: CustomEvent<{ value: string }>) => onTemplateNameChange(ev.detail.value)}
          ></or-vaadin-text-field>
        </div>
        <div class="ac-card">
          <or-translate class="ac-card-title" value="configurationTemplate.selectAttributes"></or-translate>
          ${getSelectAllTemplate(
            attributes.map((attribute) => attribute.name!),
            selected,
            onToggle
          )}
          <div class="ac-rows">
            ${attributes.map((attribute) =>
              getAttributeRowTemplate(
                asset,
                attribute,
                html`
                  <or-vaadin-checkbox
                    ?checked=${live(selected.has(attribute.name!))}
                    @change=${(ev: Event) =>
                      onToggle([attribute.name!], (ev.currentTarget as OrVaadinCheckbox).checked)}
                  >
                    <label slot="label" class="ac-name">${getAttributeNameTemplate(asset, attribute)}</label>
                  </or-vaadin-checkbox>
                `
              )
            )}
          </div>
        </div>
      </div>
      <div slot="footer" class="ac-dialog-actions">
        <or-vaadin-button theme="tertiary contrast" @click=${() => dialog.value?.close()}>
          <or-translate value="cancel"></or-translate>
        </or-vaadin-button>
        <or-vaadin-button
          theme="primary"
          ?disabled=${selected.size === 0 || templateName.trim() === ""}
          @click=${() => {
            dialog.value?.close();
            downloadConfigurationTemplate(asset, Array.from(selected), templateName);
          }}
        >
          <or-translate value="configurationTemplate.export"></or-translate>
        </or-vaadin-button>
      </div>
    </or-vaadin-dialog>
  `;

  showDialog(host, getDialogTemplate());
}

/**
 * Lets the user pick a configuration file, reports what importing it would do and, once confirmed,
 * hands the patched attributes to the caller to apply to the asset draft.
 */
export function showImportConfigurationTemplateDialog(
  host: Node,
  asset: Asset,
  onImported: (attributes: AssetAttributes) => void,
  selectedFile?: File
) {
  let file = selectedFile;
  const fileName: Ref<HTMLSpanElement> = createRef();
  const fileInput: Ref<HTMLInputElement> = createRef();
  const nextBtn: Ref<OrVaadinButton> = createRef();

  const onFileSelected = () => {
    file = fileInput.value?.files?.[0];
    if (fileName.value) {
      fileName.value.textContent = file ? file.name : i18next.t("configurationTemplate.noFileSelected");
      fileName.value.classList.toggle("ac-placeholder", !file);
    }
    if (nextBtn.value) {
      nextBtn.value.disabled = !file;
    }
  };

  const onNext = async () => {
    if (!file) {
      return;
    }

    const selected = file;
    const configuration = await selected.text();
    dialog?.close();

    previewImport(host, asset, selected.name, configuration, onImported, () =>
      showImportConfigurationTemplateDialog(host, asset, onImported, selected)
    );
  };

  const dialog = showDialog(
    host,
    html`
      <or-vaadin-dialog width=${DIALOG_WIDTH}>
        ${dialogStyle} ${getHeaderTemplate("configurationTemplate.importHeading", () => dialog?.close())}
        <div class="ac-body">
          <or-translate value="configurationTemplate.selectFileDescription"></or-translate>
          <div class="ac-card">
            <div class="ac-file-row">
              <input
                ${ref(fileInput)}
                type="file"
                accept="application/json,.json"
                style="display: none"
                @change=${() => onFileSelected()}
              />
              <or-vaadin-button @click=${() => fileInput.value?.click()}>
                <or-translate value="selectFile"></or-translate>
              </or-vaadin-button>
              <span ${ref(fileName)} class=${file ? "" : "ac-placeholder"}>
                ${file ? file.name : i18next.t("configurationTemplate.noFileSelected")}
              </span>
            </div>
          </div>
        </div>
        <div slot="footer" class="ac-dialog-actions">
          <or-vaadin-button theme="tertiary contrast" @click=${() => dialog?.close()}>
            <or-translate value="cancel"></or-translate>
          </or-vaadin-button>
          <or-vaadin-button theme="primary" ?disabled=${!file} ${ref(nextBtn)} @click=${() => onNext()}>
            <or-translate value="configurationTemplate.next"></or-translate>
          </or-vaadin-button>
        </div>
      </or-vaadin-dialog>
    `
  );
}

/** Asks the server what importing the configuration would do, and reports it. */
async function previewImport(
  host: Node,
  asset: Asset,
  fileName: string,
  configuration: string,
  onImported: (attributes: AssetAttributes) => void,
  onBack: () => void
) {
  try {
    const response = await manager.rest.api.AssetResource.previewConfigurationTemplateImport(asset.id!, {
      draft: asset,
      document: configuration,
    });
    const parameters = await getParameterGroups(response.data);
    showImportPreviewDialog(host, asset, fileName, configuration, response.data, parameters, onImported, onBack);
  } catch (error) {
    showImportFailureDialog(host, asset, configuration, error, onBack);
  }
}

/**
 * Reports what the import would change and warns that it overwrites the metadata of matched attributes. The optional
 * attributes of the asset type that the asset lacks are added, unless the user clears them. With parameters, the
 * import continues on the parameter step.
 */
function showImportPreviewDialog(
  host: Node,
  asset: Asset,
  fileName: string,
  configuration: string,
  preview: ConfigurationTemplateImportPreview,
  parameters: ParameterGroup[],
  onImported: (attributes: AssetAttributes) => void,
  onBack: () => void,
  selected = new Set<string>((preview.optionalAttributes || []).map((summary) => summary.name!))
) {
  const patchedAttributes: AssetAttributes = preview.patchedAttributes || {};
  const importable = preview.importableAttributes || [];
  const optional = preview.optionalAttributes || [];
  const dialog: Ref<OrVaadinDialog> = createRef();

  // Renders the dialog again into the container that showDialog made for it
  const update = () => {
    if (dialog.value?.parentElement) {
      render(getDialogTemplate(), dialog.value.parentElement);
    }
  };

  const onToggle = (names: string[], checked: boolean) => {
    names.forEach((name) => (checked ? selected.add(name) : selected.delete(name)));
    update();
  };

  const getDialogTemplate = () => {
    const attributes = getImportedAttributes(preview, selected);
    const groups = getImportedParameterGroups(parameters, attributes);

    return html`
      <or-vaadin-dialog ${ref(dialog)} width=${DIALOG_WIDTH}>
        ${dialogStyle} ${getHeaderTemplate("configurationTemplate.importHeading", () => dialog.value?.close())}
        <div class="ac-body">
          <span class="ac-file-name">${fileName}</span>
          ${
            importable.length > 0
              ? html`
                  <div class="ac-alert">
                    <or-icon icon="alert-circle-outline"></or-icon>
                    <or-translate value="configurationTemplate.overwriteWarning"></or-translate>
                  </div>
                  <div class="ac-card">
                    <or-translate value="configurationTemplate.matchedAttributes"></or-translate>
                    <div class="ac-rows">
                      ${importable.map((summary) => {
                        const attribute = { ...patchedAttributes[summary.name!], name: summary.name };
                        return getAttributeRowTemplate(
                          asset,
                          attribute,
                          html`
                            <or-icon icon="check"></or-icon>
                            <span class="ac-name">${getAttributeNameTemplate(asset, attribute)}</span>
                          `
                        );
                      })}
                    </div>
                  </div>
                `
              : ``
          }
          ${
            optional.length > 0
              ? html`
                  <div class="ac-card">
                    <or-translate value="configurationTemplate.optionalAttributes"></or-translate>
                    ${getSelectAllTemplate(
                      optional.map((summary) => summary.name!),
                      selected,
                      onToggle
                    )}
                    <div class="ac-rows">
                      ${optional.map((summary) => {
                        const attribute = { ...patchedAttributes[summary.name!], name: summary.name };
                        return getAttributeRowTemplate(
                          asset,
                          attribute,
                          html`
                            <or-vaadin-checkbox
                              ?checked=${live(selected.has(summary.name!))}
                              @change=${(ev: Event) =>
                                onToggle([summary.name!], (ev.currentTarget as OrVaadinCheckbox).checked)}
                            >
                              <label slot="label" class="ac-name">${getAttributeNameTemplate(asset, attribute)}</label>
                            </or-vaadin-checkbox>
                          `
                        );
                      })}
                    </div>
                  </div>
                `
              : ``
          }
          ${getSkippedTemplate(asset, preview, configuration)}
        </div>
        <div slot="footer" class="ac-dialog-actions">
          <or-vaadin-button
            theme="tertiary contrast"
            @click=${() => {
              dialog.value?.close();
              onBack();
            }}
          >
            <or-translate value="configurationTemplate.back"></or-translate>
          </or-vaadin-button>
          <or-vaadin-button
            theme="primary"
            ?disabled=${importable.length === 0 && selected.size === 0}
            @click=${() => {
              dialog.value?.close();
              if (groups.length > 0) {
                showImportParametersDialog(host, asset, fileName, attributes, groups, onImported, () =>
                  showImportPreviewDialog(
                    host,
                    asset,
                    fileName,
                    configuration,
                    preview,
                    parameters,
                    onImported,
                    onBack,
                    selected
                  )
                );
              } else {
                onImported(attributes);
              }
            }}
          >
            <or-translate
              value=${groups.length > 0 ? "configurationTemplate.next" : "configurationTemplate.import"}
            ></or-translate>
          </or-vaadin-button>
        </div>
      </or-vaadin-dialog>
    `;
  };

  showDialog(host, getDialogTemplate());
}

/** The patched attributes without the optional attributes that the user cleared. */
function getImportedAttributes(preview: ConfigurationTemplateImportPreview, selected: Set<string>): AssetAttributes {
  const attributes: AssetAttributes = { ...(preview.patchedAttributes || {}) };

  (preview.optionalAttributes || [])
    .filter((summary) => !selected.has(summary.name!))
    .forEach((summary) => delete attributes[summary.name!]);
  return attributes;
}

/**
 * Asks for the value of each shared parameter, prefilled from the template, and applies them to the attributes to
 * import. Agent ids only offer agents of their link type, and the import is blocked while a value is missing or
 * invalid, including while no agent of a needed type exists.
 */
function showImportParametersDialog(
  host: Node,
  asset: Asset,
  fileName: string,
  attributes: AssetAttributes,
  groups: ParameterGroup[],
  onImported: (attributes: AssetAttributes) => void,
  onBack: () => void
) {
  const parameters = groups.flatMap((group) => group.parameters);
  const dialog: Ref<OrVaadinDialog> = createRef();
  const importBtn: Ref<OrVaadinButton> = createRef();
  let agents: Agent[] | undefined;

  // Renders the dialog again into the container that showDialog made for it
  const update = () => {
    if (dialog.value?.parentElement) {
      render(getDialogTemplate(), dialog.value.parentElement);
    }
  };

  const updateImportBtn = () => {
    if (importBtn.value) {
      importBtn.value.disabled = !agents || !parameters.every((parameter) => parameter.valid);
    }
  };

  const refreshAgents = async () => {
    agents = [...(await loadAgents())];
    groups.forEach((group) =>
      group.parameters
        .filter((parameter) => isAgentIdParameter(parameter))
        .forEach((parameter) => resolveAgentId(parameter, getAgentsOfLinkType(agents!, group.linkType)))
    );
    update();
    updateImportBtn();
  };

  const getDialogTemplate = () => html`
    <or-vaadin-dialog ${ref(dialog)} width=${DIALOG_WIDTH}>
      ${dialogStyle} ${getHeaderTemplate("configurationTemplate.importHeading", () => dialog.value?.close())}
      <div class="ac-body">
        <span class="ac-file-name">${fileName}</span>
        <or-translate value="configurationTemplate.parametersDescription"></or-translate>
        ${groups.map(
          (group) => html`
            <div class="ac-group ac-expanded">
              <div class="ac-group-header" @click=${toggleExpanded}>
                <or-translate
                  value="configurationTemplate.parametersHeading"
                  .options=${{ type: group.title }}
                ></or-translate>
                <or-vaadin-button class="ac-expander" theme="tertiary icon">
                  <or-icon icon="chevron-up"></or-icon>
                </or-vaadin-button>
              </div>
              <div class="ac-group-details">
                ${group.parameters.map((parameter) =>
                  getParameterTemplate(asset, attributes, group, parameter, agents, updateImportBtn)
                )}
              </div>
            </div>
          `
        )}
      </div>
      <div slot="footer" class="ac-dialog-actions">
        <or-vaadin-button
          theme="tertiary contrast"
          @click=${() => {
            dialog.value?.close();
            onBack();
          }}
        >
          <or-translate value="configurationTemplate.back"></or-translate>
        </or-vaadin-button>
        <or-vaadin-button
          theme="primary"
          ?disabled=${!agents || !parameters.every((parameter) => parameter.valid)}
          ${ref(importBtn)}
          @click=${() => {
            dialog.value?.close();
            onImported(applyParameters(attributes, parameters));
          }}
        >
          <or-translate value="configurationTemplate.import"></or-translate>
        </or-vaadin-button>
      </div>
    </or-vaadin-dialog>
  `;

  showDialog(host, getDialogTemplate());

  // A parameter offers to expand its attributes only while they do not fit on one line
  const overflowObserver = new ResizeObserver((entries) =>
    entries.forEach(({ target }) =>
      target.closest(".ac-parameter")?.classList.toggle("ac-overflow", target.scrollWidth > target.clientWidth)
    )
  );
  dialog.value?.querySelectorAll(".ac-badges").forEach((badges) => overflowObserver.observe(badges));

  // Agents added or removed elsewhere, such as in another tab, update the options while the step is open
  const removeListener = addAgentsChangedListener(() => refreshAgents());
  dialog.value?.addEventListener("closed", () => {
    removeListener();
    overflowObserver.disconnect();
  });
  refreshAgents();
}

/**
 * The input of a shared parameter, with the attributes to import that it applies to. The attributes take one line and
 * a count, and expand to show all of them.
 */
function getParameterTemplate(
  asset: Asset,
  attributes: AssetAttributes,
  group: ParameterGroup,
  parameter: SharedParameter,
  agents: Agent[] | undefined,
  onChange: () => void
): TemplateResult {
  const label = fieldLabel(parameter.property, parameter.schema);
  const parameterAttributes = parameter.attributes.filter((attribute) => attribute.name! in attributes);

  return html`
    <div class="ac-parameter">
      <div class="ac-parameter-header" @click=${toggleParameterAttributes}>
        <or-vaadin-badge class="ac-counter" theme="counter">${parameterAttributes.length}</or-vaadin-badge>
        <div class="ac-badges">
          ${parameterAttributes.map(
            (attribute) => html`<or-vaadin-badge>${attributeLabel(asset, attribute)}</or-vaadin-badge>`
          )}
        </div>
        <or-vaadin-button class="ac-expander" theme="tertiary-inline icon contrast">
          <or-icon icon="chevron-down"></or-icon>
        </or-vaadin-button>
      </div>
      ${
        isAgentIdParameter(parameter)
          ? getAgentIdTemplate(group, parameter, label, agents, onChange)
          : getJsonFormsTemplate(parameter, label, onChange)
      }
    </div>
  `;
}

/** Picks one of the agents of the link type, the only agents that can resolve the other fields of the link. */
function getAgentIdTemplate(
  group: ParameterGroup,
  parameter: SharedParameter,
  label: string,
  agents: Agent[] | undefined,
  onChange: () => void
): TemplateResult {
  const options = agents ? getAgentOptions(getAgentsOfLinkType(agents, group.linkType)) : [];
  const noAgentOfType = !!agents && options.length === 0;
  // Only while no agent is picked, as the field is required
  const unknownAgent = !!agents && parameter.templateValue !== undefined && parameter.value === undefined;
  let errorMessage = "";

  if (noAgentOfType) {
    errorMessage = i18next.t("configurationTemplate.noAgentOfType", { type: group.title });
  } else if (unknownAgent) {
    errorMessage = i18next.t("configurationTemplate.unknownAgent");
  }

  return html`
    <or-vaadin-select
      label=${label}
      required
      placeholder=${i18next.t("selectAgent")}
      ?disabled=${!agents || noAgentOfType}
      ?invalid=${!!errorMessage}
      error-message=${errorMessage}
      .items=${options.map(([value, optionLabel]) => ({ value, label: optionLabel }))}
      .value=${live(parameter.value ?? "")}
      @value-changed=${(ev: CustomEvent<{ value: string }>) => {
        parameter.value = ev.detail.value || undefined;
        parameter.valid = options.some(([id]) => id === parameter.value);
        onChange();
      }}
    ></or-vaadin-select>
  `;
}

/** Renders the field with JSON Forms from its schema, which also validates the value. */
function getJsonFormsTemplate(parameter: SharedParameter, label: string, onChange: () => void): TemplateResult {
  parameter.data ??= parameter.value === undefined ? {} : { [parameter.property]: parameter.value };

  return html`
    <or-json-forms
      .renderers=${jsonFormsAttributeRenderers}
      .schema=${{
        type: "object",
        properties: { [parameter.property]: parameter.schema },
        required: parameter.required ? [parameter.property] : [],
      }}
      .uischema=${{ type: "Control", scope: `#/properties/${parameter.property}`, label }}
      .data=${parameter.data}
      .onChange=${({ data, errors }: { data?: { [property: string]: unknown }; errors?: unknown[] }) => {
        parameter.data = data;
        parameter.value = data?.[parameter.property];
        parameter.valid = !errors?.length;
        onChange();
      }}
    ></or-json-forms>
  `;
}

/**
 * The shared parameters of the agent links of the importable and optional attributes, grouped by agent link type in
 * order of appearance. Every field the agent link schema marks as a template parameter becomes one, and fields of the
 * same type holding the same value share it.
 */
async function getParameterGroups(preview: ConfigurationTemplateImportPreview): Promise<ParameterGroup[]> {
  const patchedAttributes = (preview.patchedAttributes || {}) as AssetAttributes;
  const links = [...(preview.importableAttributes || []), ...(preview.optionalAttributes || [])]
    .map((summary) => ({ ...patchedAttributes[summary.name!], name: summary.name }))
    .map((attribute) => ({ attribute, link: attribute.meta?.[WellknownMetaItems.AGENTLINK] }))
    .filter(({ link }) => typeof link?.type === "string");

  if (links.length === 0) {
    return [];
  }

  const definitions = await getAgentLinkSchemas();
  const groups = new Map<string, ParameterGroup>();
  const parameters = new Map<string, SharedParameter>();

  links.forEach(({ attribute, link }) => {
    const definition = definitions[link.type];

    Object.entries(definition?.properties || {})
      .filter(([property, schema]) => schema.templateParameter && property !== "type")
      .forEach(([property, schema]) => {
        const value = link[property] ?? undefined;
        const key = JSON.stringify([link.type, property, value ?? null]);
        let parameter = parameters.get(key);

        if (!parameter) {
          parameter = {
            property,
            schema,
            required: property === "id" || !!definition!.required?.includes(property),
            templateValue: value,
            value,
            valid: true,
            attributes: [],
          };
          parameters.set(key, parameter);

          let group = groups.get(link.type);
          if (!group) {
            group = { linkType: link.type, title: fieldLabel(link.type, definition), parameters: [] };
            groups.set(link.type, group);
          }
          group.parameters.push(parameter);
        }

        parameter.attributes.push(attribute);
      });
  });

  // Agent ids before the other fields, as the agent decides what the other fields mean
  groups.forEach((group) =>
    group.parameters.sort((a, b) => Number(isAgentIdParameter(b)) - Number(isAgentIdParameter(a)))
  );
  return [...groups.values()];
}

/**
 * The parameter groups limited to the parameters of the attributes to import. The parameters stay the same objects, so
 * their values last when the user goes back and changes the selection.
 */
function getImportedParameterGroups(groups: ParameterGroup[], attributes: AssetAttributes): ParameterGroup[] {
  return groups
    .map((group) => ({
      ...group,
      parameters: group.parameters.filter((parameter) =>
        parameter.attributes.some((attribute) => attribute.name! in attributes)
      ),
    }))
    .filter((group) => group.parameters.length > 0);
}

/** The attributes with the value of every shared parameter applied to the agent links holding it. */
function applyParameters(patchedAttributes: AssetAttributes, parameters: SharedParameter[]): AssetAttributes {
  const attributes = JSON.parse(JSON.stringify(patchedAttributes)) as AssetAttributes;

  parameters.forEach((parameter) =>
    parameter.attributes.forEach((attribute) => {
      const link = attributes[attribute.name!]?.meta?.[WellknownMetaItems.AGENTLINK];

      if (!link) {
        return;
      }
      if (parameter.value == null || parameter.value === "") {
        delete link[parameter.property];
      } else {
        link[parameter.property] = parameter.value;
      }
    })
  );

  return attributes;
}

function isAgentIdParameter(parameter: SharedParameter): boolean {
  return parameter.property === "id";
}

/** The agents whose agent links have the given type. */
function getAgentsOfLinkType(agents: Agent[], linkType: string): Agent[] {
  return agents.filter(
    (agent) =>
      (AssetModelUtil.getAssetDescriptor(agent.type) as AgentDescriptor | undefined)?.agentLinkType === linkType
  );
}

/** Keeps the picked agent while it is one of the given agents, and otherwise falls back to the template's agent. */
function resolveAgentId(parameter: SharedParameter, agents: Agent[]) {
  const isOption = (id: unknown) => agents.some((agent) => agent.id === id);

  if (!isOption(parameter.value)) {
    parameter.value = isOption(parameter.templateValue) ? parameter.templateValue : undefined;
  }
  parameter.valid = isOption(parameter.value);
}

/**
 * Reports a document that cannot be imported, with whatever the server could tell about it. A rejected file can be
 * swapped for another one by going back.
 */
function showImportFailureDialog(host: Node, asset: Asset, configuration: string, error: unknown, onBack: () => void) {
  const preview = getFailurePreview(error);
  const forbidden = (error as { response?: { status?: number } })?.response?.status === 403;
  const message = preview
    ? i18next.t(`configurationTemplate.failure.${preview.failure}`)
    : i18next.t(forbidden ? "configurationTemplate.forbidden" : "errorOccurred");
  const location = getFailureLocation(asset, preview?.failureLocation);
  const content = html`${dialogStyle}
    <div class="ac-body">
      <span>${message}</span>
      ${location ? html`<span>${location}</span>` : ``}
      ${preview ? getSkippedTemplate(asset, preview, configuration) : ``}
    </div>`;

  // Only a rejected file is helped by picking another one, not a changed asset, denied access or another error
  if (!preview || preview.failure === ConfigurationTemplateImportFailure.DRAFT_MISMATCH) {
    showErrorDialog(host, content, "configurationTemplate.importHeading");
    return;
  }

  showConfirmDialog(
    host,
    html`
      <or-vaadin-confirm-dialog>
        ${getConfirmDialogContent(
          "error tertiary",
          "configurationTemplate.importHeading",
          content,
          "close",
          html`
            <or-vaadin-button theme="tertiary contrast" slot="cancel-button" @click=${() => onBack()}>
              <or-translate value="configurationTemplate.back"></or-translate>
            </or-vaadin-button>
          `
        )}
      </or-vaadin-confirm-dialog>
    `
  );
}

/**
 * Where a rejected template fails, as its parts from the attribute down to the parameter, with list positions counted
 * from one, or nothing if that is not known.
 */
function getFailureLocation(
  asset: Asset,
  location: ConfigurationTemplateImportFailureLocation | undefined
): string | undefined {
  if (!location?.attribute && !location?.parameter) {
    return undefined;
  }
  const parts: string[] = [];

  if (location.attribute) {
    const name = attributeName(asset, { name: location.attribute });
    parts.push(i18next.t("configurationTemplate.failureLocation.attribute", { name }));
  }
  if (location.metaItem) {
    const name = Util.getMetaLabel(undefined, location.metaItem, asset.type, false);
    parts.push(i18next.t("configurationTemplate.failureLocation.configurationItem", { name }));
  }
  // A parameter path holds names and list positions, e.g. valueFilters[1].path
  for (const [, name, index] of (location.parameter ?? "").matchAll(/([^.[\]]+)|\[(\d+)]/g)) {
    if (index !== undefined) {
      parts.push(i18next.t("configurationTemplate.failureLocation.entry", { count: Number(index) + 1, ordinal: true }));
    } else if (location.metaItem) {
      parts.push(i18next.t("configurationTemplate.failureLocation.parameter", { name }));
    } else {
      parts.push(i18next.t("configurationTemplate.failureLocation.field", { name }));
    }
  }
  return `${Util.capitaliseFirstLetter(parts.join(", "))}.`;
}

/** Selects or clears all of the given names, and shows as indeterminate while only some of them are selected. */
function getSelectAllTemplate(
  names: string[],
  selected: Set<string>,
  onToggle: (names: string[], checked: boolean) => void
): TemplateResult {
  const count = names.filter((name) => selected.has(name)).length;

  return html`
    <or-vaadin-checkbox
      class="ac-select-all"
      label=${i18next.t("configurationTemplate.selectAll")}
      ?checked=${live(count === names.length)}
      ?indeterminate=${live(count > 0 && count < names.length)}
      @change=${(ev: Event) => onToggle(names, (ev.currentTarget as OrVaadinCheckbox).checked)}
    ></or-vaadin-checkbox>
  `;
}

function getHeaderTemplate(titleKey: string, onClose: () => void): TemplateResult {
  return html`
    <div slot="header-content" class="ac-dialog-header">
      <h2><or-translate value=${titleKey}></or-translate></h2>
      <or-vaadin-button theme="tertiary icon" @click=${() => onClose()}>
        <or-icon icon="close"></or-icon>
      </or-vaadin-button>
    </div>
  `;
}

/** The attributes of the file that are not imported, as the file holds them. */
function getSkippedTemplate(
  asset: Asset,
  preview: ConfigurationTemplateImportPreview,
  configuration: string
): TemplateResult | string {
  const skipped = [
    ...(preview.missingAttributes || []).map((attribute) => attribute.name!),
    ...(preview.typeMismatches || []).map((mismatch) => mismatch.name!),
    ...(preview.customAttributes || []).map((attribute) => attribute.name!),
  ];

  if (skipped.length === 0) {
    return ``;
  }

  const fileAttributes = getFileAttributes(configuration);

  return html`
    <div class="ac-card">
      <or-translate value="configurationTemplate.skippedAttributes"></or-translate>
      <div class="ac-rows">
        ${skipped.map((name) => {
          const attribute = { ...fileAttributes[name], name };
          return getAttributeRowTemplate(
            asset,
            attribute,
            html`
              <or-icon icon="close"></or-icon>
              <span class="ac-name">${getAttributeNameTemplate(asset, attribute)}</span>
            `
          );
        })}
      </div>
    </div>
  `;
}

/** An attribute with its configuration items, which the row expands to show. */
function getAttributeRowTemplate(asset: Asset, attribute: Attribute<any>, lead: TemplateResult): TemplateResult {
  return html`
    <div class="ac-row">
      <div class="ac-row-header" @click=${toggleExpanded}>
        ${lead}
        <or-vaadin-badge theme="counter">${Object.keys(getTemplateMeta(attribute)).length}</or-vaadin-badge>
        <or-vaadin-button class="ac-expander" theme="tertiary icon">
          <or-icon icon="chevron-down"></or-icon>
        </or-vaadin-button>
      </div>
      <div class="ac-row-details">
        ${getConfigurationItemViews(asset, attribute).map(
          (item) => html`
            <div class="ac-item">
              <div class="ac-item-header">
                <span class="ac-item-label">${item.label}</span>
                ${
                  item.json
                    ? html`
                        <or-vaadin-button theme="tertiary small" @click=${toggleJson}>
                          <or-translate value="configurationTemplate.json"></or-translate>
                        </or-vaadin-button>
                      `
                    : ``
                }
              </div>
              ${
                item.value !== undefined
                  ? html`<span class="ac-item-value" title=${item.value}>${item.value}</span>`
                  : ``
              }
              ${item.json ? html`<pre class="ac-item-json">${item.json}</pre>` : ``}
            </div>
          `
        )}
      </div>
    </div>
  `;
}

/** Expands or collapses the section of the clicked header. */
function toggleExpanded(ev: Event) {
  const header = ev.currentTarget as HTMLElement;
  const section = header.parentElement;
  const icon = header.querySelector(".ac-expander or-icon") as OrIcon | null;

  // A checkbox in the header only toggles itself
  if (!section || (ev.target as Element).closest("or-vaadin-checkbox")) {
    return;
  }

  section.classList.toggle("ac-expanded");

  if (icon) {
    icon.icon = section.classList.contains("ac-expanded") ? "chevron-up" : "chevron-down";
  }
}

/** Expands or collapses the attributes of a parameter, unless they all fit on one line. */
function toggleParameterAttributes(ev: Event) {
  if ((ev.currentTarget as HTMLElement).parentElement?.matches(".ac-overflow, .ac-expanded")) {
    toggleExpanded(ev);
  }
}

async function downloadConfigurationTemplate(asset: Asset, attributeNames: string[], templateName: string) {
  try {
    const response = await manager.rest.api.AssetResource.exportConfigurationTemplate(asset.id!, {
      attributeName: attributeNames,
    });
    const blob = new Blob([JSON.stringify(response.data, null, 2)], { type: "application/json" });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    const fileName = templateName.trim();
    link.setAttribute("download", fileName.toLowerCase().endsWith(".json") ? fileName : `${fileName}.json`);
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
  } catch (error) {
    console.error("Failed to export the configuration template", error);
    showSnackbar(undefined, "errorOccurred");
  }
}

/** The report the server sends along with a rejected import, if this is one. */
function getFailurePreview(error: unknown): ConfigurationTemplateImportPreview | undefined {
  const data = (error as { response?: { data?: ConfigurationTemplateImportPreview } })?.response?.data;
  return data?.failure ? data : undefined;
}

/** The attributes of a configuration file keyed by name, or none if it cannot be read. */
function getFileAttributes(configuration: string): AssetAttributes {
  try {
    const attributes = JSON.parse(configuration)?.attributes;
    return attributes && typeof attributes === "object" ? (attributes as AssetAttributes) : {};
  } catch {
    return {};
  }
}

/** The attribute label, which truncates when it does not fit, followed by its value type, which stays visible. */
function getAttributeNameTemplate(asset: Asset, attribute: Attribute<any>): TemplateResult {
  return html`
    <span class="ac-name-text" title=${attributeLabel(asset, attribute)}>${attributeName(asset, attribute)}</span>
    <span class="ac-name-type">(${Util.getValueDescriptorLabel(attribute.type)})</span>
  `;
}

/** The attribute label with its value type, as the Figma dialogs show it, e.g. "Model (Text)". */
function attributeLabel(asset: Asset, attribute: Attribute<any>): string {
  return `${attributeName(asset, attribute)} (${Util.getValueDescriptorLabel(attribute.type)})`;
}

function attributeName(asset: Asset, attribute: Attribute<any>): string {
  const descriptor = AssetModelUtil.getAttributeDescriptor(attribute.name!, asset.type!);
  return Util.getAttributeLabel(attribute, descriptor, asset.type, false);
}

/** The configuration items of an attribute that a template holds, sorted by label. */
function getConfigurationItemViews(asset: Asset, attribute: Attribute<any>): ConfigurationItemView[] {
  return Object.entries(getTemplateMeta(attribute))
    .map(([name, value]) => getConfigurationItemView(asset, name, value))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * A configuration item with its value in short: a plain value as it is, labeled with its value type, an item that has a
 * short form as that, and any other list of plain values comma separated. Any other value only shows as formatted JSON,
 * through its JSON button, which a short form has as well.
 */
function getConfigurationItemView(asset: Asset, name: string, value: unknown): ConfigurationItemView {
  const label = Util.getMetaLabel(undefined, name, asset.type, false);

  if (value === null || typeof value !== "object") {
    const type = AssetModelUtil.getMetaItemDescriptor(name)?.type;
    return { label: type ? `${label} (${Util.getValueDescriptorLabel(type)})` : label, value: String(value) };
  }
  const json = JSON.stringify(value, null, 2);
  const shortValue = SHORT_VALUES[name]?.(value);

  if (shortValue) {
    return { label, value: shortValue, json };
  }
  if (Array.isArray(value) && value.every((item) => item === null || typeof item !== "object")) {
    return { label, value: value.join(", ") };
  }
  return { label, json };
}

/** The short forms of configuration items, by item name. */
const SHORT_VALUES: { [name: string]: (value: any) => string | undefined } = {
  [WellknownMetaItems.AGENTLINK]: getAgentLinkShortValue,
  [WellknownMetaItems.CONSTRAINTS]: (constraints: ValueConstraint[]) => getNames(constraints.map(({ type }) => type)),
  [WellknownMetaItems.FORMAT]: (format: ValueFormat) => getNames(Object.keys(format)),
  [WellknownMetaItems.UNITS]: (units: string[]) => Util.resolveUnits(units),
};

/** An agent link as its type and agent id, e.g. "SimulatorAgentLink (5Bg0X…)". */
function getAgentLinkShortValue(link: { type?: unknown; id?: unknown }): string | undefined {
  if (typeof link.type !== "string") {
    return undefined;
  }
  return link.id ? `${link.type} (${String(link.id)})` : link.type;
}

/** Names in sentence case, comma separated, e.g. "Not blank, Size". */
function getNames(names: string[]): string {
  return names.map((name) => Util.camelCaseToSentenceCase(name)).join(", ");
}

/** Shows or hides the formatted JSON of a configuration item. */
function toggleJson(ev: Event) {
  (ev.currentTarget as HTMLElement).closest(".ac-item")?.classList.toggle("ac-json-shown");
}

/** The label of a schema field, translated through the i18n key its JSON Schema annotations give it. */
function fieldLabel(property: string, schema?: ParameterSchema): string {
  const defaultValue = schema?.title || Util.camelCaseToSentenceCase(property);
  const key = schema?.i18n ? `${schema.i18n}.label` : undefined;
  return (key && (i18next.t(key, { defaultValue }) || i18next.t(key, { defaultValue, lng: "en" }))) || defaultValue;
}

/** The JSON schema of every agent link type, keyed by link type. */
async function getAgentLinkSchemas(): Promise<{ [linkType: string]: ParameterSchema }> {
  const response = await manager.rest.api.AssetModelResource.getValueDescriptorSchema({
    name: WellknownValueTypes.AGENTLINK,
  });
  return (response.data as ParameterSchema).definitions || {};
}
