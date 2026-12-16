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
 * The studio's icon set: Material Design Icons by their MDI names (the Manager's icon set, `@mdi/js`, the same source
 * as `icons.ts`), as SVG path data, for the icons of menus and menu items (docs/navigation.md, "Menus") and of state
 * rules (docs/presentation.md, "State definitions"). The icon picker offers these. The built-ins `menu-nav`,
 * `value-display` and `data-table` draw the same paths (a generated copy between the `@view-studio:icons` markers of
 * each `widget.js`, checked by the test `menu icons`); for any other name `menu-nav` shows a letter badge and the
 * state formatting the tone's marker.
 */
import {
  mdiViewDashboard, mdiHome, mdiMenu, mdiApplicationOutline, mdiChartLine, mdiChartBar, mdiChartPie, mdiTableLarge,
  mdiFileChart, mdiFileDocumentOutline, mdiFormatListBulleted, mdiCog, mdiTune, mdiAccount, mdiAccountGroup, mdiBell,
  mdiAlert, mdiAlertCircle, mdiInformation, mdiHelpCircle, mdiMap, mdiMapMarker, mdiDomain, mdiCubeOutline,
  mdiEngine, mdiThermometer, mdiGauge, mdiSpeedometer, mdiFlash, mdiWater, mdiFire, mdiLightbulb,
  mdiSolarPower, mdiBattery, mdiCalendar, mdiClockOutline, mdiHistory, mdiWrench, mdiTools, mdiFolder,
  mdiDatabase, mdiServer, mdiLan, mdiWifi, mdiMonitor, mdiTruck, mdiPackageVariant, mdiLeaf,
  mdiStar, mdiBookOpenVariant, mdiOpenInNew, mdiLinkVariant, mdiEmail, mdiMagnify, mdiPlay, mdiPower,
  mdiLock, mdiLogout, mdiPuzzle, mdiWeb, mdiPause, mdiStop, mdiSwapHorizontal, mdiCheck, mdiCheckCircle, mdiClose,
  mdiFactory, mdiTarget,
} from '@mdi/js';

export const NAMED_ICONS: Readonly<Record<string, string>> = Object.freeze({
  'view-dashboard': mdiViewDashboard,
  'home': mdiHome,
  'menu': mdiMenu,
  'application-outline': mdiApplicationOutline,
  'chart-line': mdiChartLine,
  'chart-bar': mdiChartBar,
  'chart-pie': mdiChartPie,
  'table-large': mdiTableLarge,
  'file-chart': mdiFileChart,
  'file-document-outline': mdiFileDocumentOutline,
  'format-list-bulleted': mdiFormatListBulleted,
  'cog': mdiCog,
  'tune': mdiTune,
  'account': mdiAccount,
  'account-group': mdiAccountGroup,
  'bell': mdiBell,
  'alert': mdiAlert,
  'alert-circle': mdiAlertCircle,
  'information': mdiInformation,
  'help-circle': mdiHelpCircle,
  'map': mdiMap,
  'map-marker': mdiMapMarker,
  'domain': mdiDomain,
  'cube-outline': mdiCubeOutline,
  'engine': mdiEngine,
  'thermometer': mdiThermometer,
  'gauge': mdiGauge,
  'speedometer': mdiSpeedometer,
  'flash': mdiFlash,
  'water': mdiWater,
  'fire': mdiFire,
  'lightbulb': mdiLightbulb,
  'solar-power': mdiSolarPower,
  'battery': mdiBattery,
  'calendar': mdiCalendar,
  'clock-outline': mdiClockOutline,
  'history': mdiHistory,
  'wrench': mdiWrench,
  'tools': mdiTools,
  'folder': mdiFolder,
  'database': mdiDatabase,
  'server': mdiServer,
  'lan': mdiLan,
  'wifi': mdiWifi,
  'monitor': mdiMonitor,
  'truck': mdiTruck,
  'package-variant': mdiPackageVariant,
  'leaf': mdiLeaf,
  'star': mdiStar,
  'book-open-variant': mdiBookOpenVariant,
  'open-in-new': mdiOpenInNew,
  'link-variant': mdiLinkVariant,
  'email': mdiEmail,
  'magnify': mdiMagnify,
  'play': mdiPlay,
  'power': mdiPower,
  'lock': mdiLock,
  'logout': mdiLogout,
  'puzzle': mdiPuzzle,
  'web': mdiWeb,
  'pause': mdiPause,
  'stop': mdiStop,
  'swap-horizontal': mdiSwapHorizontal,
  'check': mdiCheck,
  'check-circle': mdiCheckCircle,
  'close': mdiClose,
  'factory': mdiFactory,
  'target': mdiTarget,
});

/** The marker of a state rule's tone, drawn when the rule has no icon of the set (the built-ins' `TONE_MARKERS`). */
export const TONE_MARKERS: Readonly<Record<string, string>> = Object.freeze({ good: '✓', warning: '▲', critical: '✕', info: 'ℹ', neutral: '•' });

/** The names of the set, in the picker's order. */
export const NAMED_ICON_NAMES: readonly string[] = Object.keys(NAMED_ICONS);

/** The SVG path of a named icon, or undefined for a name outside the set. */
export function namedIconPath(name: string | undefined): string | undefined {
  return name && Object.prototype.hasOwnProperty.call(NAMED_ICONS, name) ? NAMED_ICONS[name] : undefined;
}
