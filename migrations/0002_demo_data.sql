-- Fictional demo accounts. The shared demo password is in the README.
INSERT INTO users (id, name, email, role, tier, password_salt, password_hash) VALUES
  ('staff', 'Ballykeel Staff', 'staff@ballykeel.example', 'staff', NULL, '4401c7df33214915a50ac71833085929', 'ee0b61579c315fa3a65b7cfda317b7a4a4261cf6e8c84c921146d51691c70f56'),
  ('harbour', 'Harbour Motors', 'harbour@demo.example', 'trade', 'Bronze', 'bbe27e3783817f91c5f61cb4d1002cf7', '9e2e15c8207a980c58fffbc1f9403d142990552c470fde79eacd104cf4ea8ddd'),
  ('lee', 'Lee Auto Repairs', 'lee@demo.example', 'trade', 'Silver', '8c42b5d733e6a24dd25edcab4bb2a2f2', '646f06db7da0c319c166770a2381e86240bb61506447d164c33bb6eb32418398'),
  ('oak', 'Oak Bodyworks', 'oak@demo.example', 'trade', 'Gold', '505c17da1cb0e8ad3538b06251ca8735', 'b8a0f0b75c793ad92939e4c10031649b9429f3c68c6619c6ff9a24ba3c09201d');

INSERT INTO parts (part_number, description, list_price_cents, stock) VALUES
  ('BRK-1042', 'Front brake pads Ford Focus 2015-2018', 5200, 22),
  ('FLT-0310', 'Oil filter VW 1.6 TDI', 995, 140),
  ('BAT-0075', '075 car battery 12V 60Ah', 11200, 6),
  ('WPR-2400', 'Wiper blade 24 inch', 1420, 0),
  ('CLT-5531', 'Clutch kit Toyota Corolla 2009-2013', 26500, 3);
