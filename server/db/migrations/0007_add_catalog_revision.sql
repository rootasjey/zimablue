-- Each page of a tagged collection must come from the same catalog revision.
CREATE TABLE catalog_revision (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL DEFAULT 0
);
INSERT INTO catalog_revision (id, revision) VALUES (1, 0);

CREATE TRIGGER catalog_revision_images_insert AFTER INSERT ON images BEGIN
  UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;
-- Counters are informational and do not affect collection membership or artwork content.
CREATE TRIGGER catalog_revision_images_update AFTER UPDATE OF
  name, description, pathname, slug, variants, w, h, x, y, user_id,
  aspect_group_id, aspect_label, created_at ON images BEGIN
  UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;
CREATE TRIGGER catalog_revision_images_delete AFTER DELETE ON images BEGIN
  UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;
CREATE TRIGGER catalog_revision_tags_insert AFTER INSERT ON tags BEGIN
  UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;
CREATE TRIGGER catalog_revision_tags_update AFTER UPDATE ON tags BEGIN
  UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;
CREATE TRIGGER catalog_revision_tags_delete AFTER DELETE ON tags BEGIN
  UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;
CREATE TRIGGER catalog_revision_image_tags_insert AFTER INSERT ON image_tags BEGIN
  UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;
CREATE TRIGGER catalog_revision_image_tags_delete AFTER DELETE ON image_tags BEGIN
  UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;
CREATE TRIGGER catalog_revision_image_tags_update AFTER UPDATE ON image_tags BEGIN
  UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;
