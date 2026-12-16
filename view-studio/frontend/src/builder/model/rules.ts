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

/** Stable codes of the validator results (docs/views.md, "Validator rules", docs/views.md, "The document"). */

export type RuleCode =
  | 'endpoint-kind'
  | 'widget-not-found'
  | 'source-not-found'
  | 'property-undeclared'
  | 'property-direction'
  | 'type-mismatch'
  | 'target-has-source'
  | 'self-binding'
  | 'target-read-only'
  | 'parameter-undeclared'
  | 'session-field-unknown'
  | 'source-input-unknown'
  | 'source-output-unknown'
  | 'trigger-event-unknown'
  | 'handler-service-unknown'
  | 'duplicate-event'
  | 'binding-cycle'
  | 'required-input-missing'
  // Navigation (docs/navigation.md, "`view-slot`" and "The `NAVIGATE` data source")
  | 'layout-slot-count'
  | 'slot-outside-layout'
  | 'navigate-config'
  // Presentation (docs/presentation.md, "Builder warnings"): warnings, the server does not check them
  | 'localization-key-unknown'
  | 'state-unknown'
  | 'theme-unknown'
  // Packaging (docs/packaging.md): a warning from the server's dependency list of the saved view
  | 'dependency-missing'
  // Table columns (docs/views.md, "The document"): a warning, the server does not check table columns
  | 'column-invalid'
  // Beyond the numbered rules: the server's structural rules that no numbered rule covers, and its publish checks
  | 'structure'
  | 'widget-type-unknown'
  | 'not-a-container'
  // Reminders (docs/views.md, "Validator rules", last line)
  | 'source-never-loaded';

export interface RuleInfo {
  code: RuleCode;
  /** Number in docs/views.md, "Validator rules"; absent for the extra codes and the reminders. */
  number?: number;
  /** Also checked by the server (marked in docs/views.md, "Validator rules", or a structural or publish rule of the view document). */
  server: 'save' | 'publish' | 'no';
  kind: 'rule' | 'structure' | 'reminder';
  title: string;
}

export const RULES: readonly RuleInfo[] = [
  { code: 'endpoint-kind', number: 1, server: 'save', kind: 'rule', title: 'Endpoint kind unknown' },
  { code: 'widget-not-found', number: 2, server: 'save', kind: 'rule', title: 'Widget not found' },
  { code: 'source-not-found', number: 3, server: 'save', kind: 'rule', title: 'Data source not found' },
  { code: 'property-undeclared', number: 4, server: 'no', kind: 'rule', title: 'Property not declared by the widget' },
  { code: 'property-direction', number: 5, server: 'no', kind: 'rule', title: 'Property not bindable in this direction' },
  { code: 'type-mismatch', number: 6, server: 'save', kind: 'rule', title: 'Types not convertible' },
  { code: 'target-has-source', number: 7, server: 'no', kind: 'rule', title: 'Target already has another source' },
  { code: 'self-binding', number: 8, server: 'save', kind: 'rule', title: 'Binding from an endpoint to itself' },
  { code: 'target-read-only', number: 9, server: 'save', kind: 'rule', title: 'Session value used as a target' },
  { code: 'parameter-undeclared', number: 10, server: 'save', kind: 'rule', title: 'View parameter not declared' },
  { code: 'session-field-unknown', number: 11, server: 'no', kind: 'rule', title: 'Session field unknown' },
  { code: 'source-input-unknown', number: 12, server: 'no', kind: 'rule', title: 'Data source input not defined for its type' },
  { code: 'source-output-unknown', number: 13, server: 'no', kind: 'rule', title: 'Data source output not available for its type' },
  { code: 'trigger-event-unknown', number: 14, server: 'no', kind: 'rule', title: 'Trigger event not available' },
  { code: 'handler-service-unknown', number: 15, server: 'no', kind: 'rule', title: 'Service not available' },
  { code: 'duplicate-event', number: 16, server: 'save', kind: 'rule', title: 'Duplicate event link' },
  { code: 'binding-cycle', number: 17, server: 'no', kind: 'rule', title: 'Cycle in the bindings' },
  { code: 'required-input-missing', number: 18, server: 'publish', kind: 'rule', title: 'Required data source input without a value' },
  { code: 'layout-slot-count', number: 19, server: 'publish', kind: 'rule', title: 'A layout needs exactly one view slot' },
  { code: 'slot-outside-layout', number: 20, server: 'publish', kind: 'rule', title: 'View slot in a page or dialog' },
  { code: 'navigate-config', number: 21, server: 'publish', kind: 'rule', title: 'Navigation without a valid target' },
  { code: 'localization-key-unknown', number: 22, server: 'no', kind: 'rule', title: 'Text key unknown' },
  { code: 'state-unknown', number: 23, server: 'no', kind: 'rule', title: 'State definition unknown' },
  { code: 'theme-unknown', number: 24, server: 'no', kind: 'rule', title: 'Theme unknown' },
  { code: 'dependency-missing', number: 25, server: 'no', kind: 'rule', title: 'Dependency missing in the realm' },
  { code: 'column-invalid', number: 26, server: 'no', kind: 'rule', title: 'Table column member not usable' },
  { code: 'structure', server: 'save', kind: 'structure', title: 'Document structure' },
  { code: 'widget-type-unknown', server: 'publish', kind: 'structure', title: 'Widget type not available' },
  { code: 'not-a-container', server: 'publish', kind: 'structure', title: 'Children under a widget that is not a container' },
  { code: 'source-never-loaded', server: 'no', kind: 'reminder', title: 'Data source that nothing loads' },
];

export function ruleInfo(code: RuleCode): RuleInfo {
  return RULES.find((r) => r.code === code) as RuleInfo;
}
