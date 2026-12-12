-- Fictional catalogue entries for search and pricing demonstrations.
-- Vehicle names and years are examples, not verified compatibility data.
INSERT INTO parts (part_number, description, list_price_cents, stock) VALUES
  ('BRK-1043', 'Rear brake pads Ford Focus 2015-2018', 4000, 17),
  ('BRK-1044', 'Front brake discs Ford Focus 2015-2018 pair', 8950, 0),
  ('BRK-1120', 'Front brake pads VW Golf 1.6 TDI', 4650, 12),
  ('BRK-1121', 'Rear brake discs VW Golf 1.6 TDI pair', 7695, 6),
  ('BRK-1260', 'Front brake pads Toyota Yaris 2012-2016', 3690, 9),
  ('BRK-1390', 'Rear brake caliper BMW 320d left', 11700, 2),

  ('FLT-0311', 'Air filter Ford Focus 1.6 TDCi', 1675, 24),
  ('FLT-0312', 'Cabin filter Ford Focus 2015-2018', 1495, 8),
  ('FLT-0320', 'Fuel filter VW Golf 1.6 TDI', 2850, 11),
  ('FLT-0321', 'Cabin filter Volkswagen Polo 2014-2017', 1320, 0),
  ('FLT-0330', 'Oil filter Toyota Corolla 1.4 D-4D', 1125, 36),
  ('FLT-0340', 'Air filter Nissan Qashqai 1.5 dCi', 1835, 14),

  ('BAT-0096', '096 car battery 12V 70Ah', 13800, 4),
  ('LMP-5520', 'Headlamp bulb H4 12V 60/55W', 670, 45),
  ('SPK-4110', 'Spark plug Toyota Yaris 1.3 petrol', 1250, 32),
  ('ALT-2105', 'Alternator Ford Fiesta 1.25 petrol', 18600, 0),
  ('STR-2210', 'Starter motor VW Golf 2.0 TDI', 15875, 3),

  ('ENG-4010', 'Timing belt kit VW Golf 1.6 TDI', 12850, 5),
  ('ENG-4020', 'Water pump Ford Focus 1.6 TDCi', 6450, 7),
  ('ENG-4030', 'Engine coolant ready mix 5 litre', 2150, 18),
  ('ENG-4040', 'Engine oil 5W-30 synthetic 5 litre', 4875, 27),
  ('ENG-4050', 'Auxiliary belt Renault Clio 1.5 dCi', 2230, 13),

  ('CLT-5532', 'Clutch kit Nissan Micra 1.2 petrol', 16800, 4),
  ('GBX-6010', 'Gearbox mount Volkswagen Polo 1.2 petrol', 5295, 6),
  ('FLY-6020', 'Dual mass flywheel BMW 320d', 34200, 0),

  ('WPR-1800', 'Front wiper 18 inch', 1140, 31),
  ('WPR-2100', 'Front wiper 21 inch', 1360, 16),

  ('SUS-7010', 'Rear shock absorber Toyota Corolla 2014-2018', 6150, 10),
  ('SUS-7020', 'Front coil spring Nissan Qashqai 2014-2017', 4950, 7),
  ('SUS-7030', 'Lower ball joint Ford Fiesta 2009-2016', 2845, 12),
  ('SUS-7040', 'Front control arm BMW 320d right', 10800, 2),
  ('SUS-7050', 'Outer tie rod end Skoda Octavia 1.6 TDI', 2175, 0),

  ('EXH-7720', 'Exhaust clamp 55 mm', 395, 62),
  ('EXH-7730', 'Exhaust rear silencer Toyota Yaris 1.3 petrol', 8450, 3),
  ('EXH-7740', 'Exhaust mounting rubber Ford Fiesta', 575, 40)
ON CONFLICT(part_number) DO NOTHING;

-- Invalidate older previews only if parts were added. Keep the last undo.
UPDATE catalogue_state SET revision = revision + 1 WHERE id = 1 AND changes() > 0;
