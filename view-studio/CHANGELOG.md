# Changelog

## 0.1.0 (2026-12-16)

First public version, for OpenRemote Manager 1.36.0.

- Backend: an OpenRemote Manager extension (Java 21) with the View Studio REST API under
  `/api/{realm}/view-studio/`, its own database schema `view_studio` (migrations V001, V002) and twelve built-in
  widgets.
- Frontend: Widget Studio (in-browser widget editor with a code editor and a live preview), Library Manager, View
  Builder, menus, themes, state definitions and localization editors, the view runtime, a stand-alone shell and the
  Views and Widgets tabs inside the Manager UI.
- Export and import of views with their dependencies as a bundle.
- Deploy scripts for a Manager running with Docker Compose (over SSH or locally), unit tests (backend and frontend),
  a live API test suite, and a small example widget, `examples/hello-widget`, with its own Node test.
