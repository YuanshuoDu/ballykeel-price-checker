-- Keep the binary payload out of catalogue queries. A replacement gets a new URL.
CREATE TABLE part_images (
  part_number TEXT PRIMARY KEY NOT NULL REFERENCES parts(part_number) ON DELETE CASCADE,
  id TEXT UNIQUE NOT NULL,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  width INTEGER NOT NULL CHECK (width BETWEEN 1 AND 1024),
  height INTEGER NOT NULL CHECK (height BETWEEN 1 AND 1024),
  byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 131072),
  data_base64 TEXT NOT NULL CHECK (length(data_base64) = ((byte_size + 2) / 3) * 4)
) STRICT;
