-- Kamilisha's M-Pesa Paybill. Only filled in where no Paybill has been saved yet.
INSERT INTO settings (key, value) VALUES ('paybill', '930591')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value WHERE settings.value IS NULL OR settings.value = '';
