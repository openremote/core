/*
 * View Studio for OpenRemote
 * Copyright (C) 2026 Can Otruş <canotrus@gmail.com>
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * JSON schema (draft-07) of the widget manifest, docs/widgets.md / docs/api.md "Manifest". Used by the Monaco
 * JSON language service to validate and complete the manifest tab. The server remains the authority.
 */
import { BASE_TYPES, PROPERTY_EDITORS, PROPERTY_REFERENCE_KINDS } from './types.js';

export const MANIFEST_SCHEMA_URI = 'https://view-studio.local/schemas/widget-manifest.json';

const eventList = {
  type: 'array',
  maxItems: 50,
  uniqueItems: true,
  items: { type: 'string', pattern: '^[A-Z][A-Za-z0-9]{0,62}$' },
};

export const MANIFEST_SCHEMA: Record<string, unknown> = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: MANIFEST_SCHEMA_URI,
  title: 'View Studio widget manifest',
  type: 'object',
  additionalProperties: false,
  required: ['name', 'displayName', 'category', 'properties', 'events', 'services'],
  properties: {
    name: {
      type: 'string', pattern: '^[a-z][a-z0-9-]{2,62}$',
      description: 'Widget name; must equal the name the widget was created with.',
    },
    displayName: { type: 'string', minLength: 1, maxLength: 120, pattern: '\\S', description: 'Name shown to users.' },
    category: { type: 'string', minLength: 1, maxLength: 60, pattern: '\\S', description: 'Palette group, for example "Charts".' },
    icon: { type: 'string', pattern: '^[a-z0-9-]{1,60}$', description: 'Material Design icon name, for example "chart-line".' },
    isContainer: { type: 'boolean', default: false, description: 'The widget can hold child widgets.' },
    isFlexContainer: { type: 'boolean', default: false, description: 'Children are laid out by flex rules; needs isContainer.' },
    defaultSize: {
      type: 'object',
      additionalProperties: false,
      required: ['width', 'height'],
      properties: {
        width: { type: 'integer', minimum: 16, maximum: 4000 },
        height: { type: 'integer', minimum: 16, maximum: 4000 },
      },
      description: 'Initial size in pixels.',
    },
    properties: {
      type: 'object',
      maxProperties: 200,
      propertyNames: { pattern: '^[a-zA-Z][a-zA-Z0-9]{0,62}$' },
      additionalProperties: { $ref: '#/definitions/property' },
      description: 'Bindable properties of the widget.',
    },
    events: { ...eventList, description: 'Events the widget emits with ctx.emit(name, payload).' },
    services: { ...eventList, description: 'Services the widget offers through invoke(name, args, ctx).' },
    localizationKeys: {
      type: 'array',
      maxItems: 200,
      uniqueItems: true,
      items: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,119}(\\.\\*)?$' },
      description: 'Localization keys the code builds at run time: exact keys, or "prefix.*" for every key that starts with "prefix.". Keys passed as literals to ctx.t(\'...\') are found without this list. Used by dependencies, usage and export.',
    },
  },
  allOf: [{
    if: { properties: { isFlexContainer: { const: true } }, required: ['isFlexContainer'] },
    then: { properties: { isContainer: { const: true } }, required: ['isContainer'] },
  }],
  definitions: {
    property: {
      type: 'object',
      additionalProperties: false,
      required: ['baseType'],
      properties: {
        baseType: { enum: [...BASE_TYPES], description: 'Value type of the property.' },
        isBindingTarget: { type: 'boolean', default: false, description: 'May receive values from a binding.' },
        isBindingSource: { type: 'boolean', default: false, description: 'May be the source of a binding.' },
        defaultValue: { description: 'Initial value; must match baseType (null always matches).' },
        localizable: { type: 'boolean', description: 'Only for STRING: the value may contain [[token]] keys.' },
        editor: { enum: [...PROPERTY_EDITORS], description: 'Editor hint for the builder; "columns" (JSON only): the table column editor, fields from the DATATABLE target property "Data", else the first one; "menu" (STRING only): a picker of the realm\'s menus; "state" (STRING only): a state definition name; "theme" (STRING only): a theme name.' },
        options: { type: 'array', minItems: 1, uniqueItems: true, description: 'Choices; required with editor "select".' },
        references: { enum: [...PROPERTY_REFERENCE_KINDS], description: 'STRING or JSON only: every string of the value (at any depth of a JSON value) names a view, menu, theme or state; used by dependencies, usage and export.' },
      },
      allOf: [
        {
          if: { properties: { editor: { const: 'select' } }, required: ['editor'] },
          then: { required: ['options'] },
          else: { not: { required: ['options'] } },
        },
        {
          if: { properties: { editor: { const: 'columns' } }, required: ['editor'] },
          then: { properties: { baseType: { const: 'JSON' } } },
        },
        {
          if: { properties: { editor: { const: 'menu' } }, required: ['editor'] },
          then: { properties: { baseType: { const: 'STRING' } } },
        },
        {
          if: { properties: { editor: { const: 'state' } }, required: ['editor'] },
          then: { properties: { baseType: { const: 'STRING' } } },
        },
        {
          if: { properties: { editor: { const: 'theme' } }, required: ['editor'] },
          then: { properties: { baseType: { const: 'STRING' } } },
        },
        {
          if: { required: ['references'] },
          then: { properties: { baseType: { enum: ['STRING', 'JSON'] } } },
        },
        {
          if: { required: ['localizable'] },
          then: { properties: { baseType: { const: 'STRING' } } },
        },
      ],
    },
  },
};
