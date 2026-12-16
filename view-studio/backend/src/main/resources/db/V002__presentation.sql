-- View Studio schema contract, version 2 (Phase 4: localization, themes and state formatting, PRESENTATION.md 1.1).
-- Additive only: V001 stays as it is. Every statement is schema qualified. Nothing outside view_studio is touched.
-- localization_tables is unchanged (one table per realm; the column name always holds 'main').

ALTER TABLE view_studio.themes
    ADD COLUMN display_name VARCHAR(120)  NOT NULL DEFAULT '',
    ADD COLUMN description  VARCHAR(2000),
    ADD COLUMN is_default   BOOLEAN       NOT NULL DEFAULT FALSE;

-- Themes written before this migration (the API did not offer them, so normally none) get their name as display name.
UPDATE view_studio.themes SET display_name = name WHERE display_name = '';

-- At most one default theme per realm.
CREATE UNIQUE INDEX themes_realm_default_uq ON view_studio.themes (realm) WHERE is_default;

ALTER TABLE view_studio.state_definitions
    ADD COLUMN display_name VARCHAR(120)  NOT NULL DEFAULT '',
    ADD COLUMN description  VARCHAR(2000);

UPDATE view_studio.state_definitions SET display_name = name WHERE display_name = '';

-- views.theme_id exists since V001 without a reference. A value that names no theme (none was ever written by the
-- API) is cleared first, so that the foreign key can be added to a database that already holds views.
UPDATE view_studio.views SET theme_id = NULL
 WHERE theme_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM view_studio.themes t WHERE t.id = view_studio.views.theme_id);

ALTER TABLE view_studio.views
    ADD CONSTRAINT views_theme_fk FOREIGN KEY (theme_id) REFERENCES view_studio.themes (id) ON DELETE SET NULL;

CREATE INDEX views_theme_idx ON view_studio.views (theme_id);
