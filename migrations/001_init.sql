CREATE TABLE admins (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username      text NOT NULL UNIQUE,
  password_hash text NOT NULL
);

CREATE TABLE sessions (
  token_hash bytea PRIMARY KEY,
  admin_id   bigint NOT NULL REFERENCES admins ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE series (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name      text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  min_value double precision NOT NULL,
  max_value double precision NOT NULL,
  color     text NOT NULL CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
  icon      text,
  unit      text CHECK (char_length(unit) <= 20),
  CHECK (min_value < max_value)
);

CREATE TABLE sensors (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  series_id  bigint NOT NULL REFERENCES series ON DELETE CASCADE,
  key_hash   bytea NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sensors_series_idx ON sensors (series_id);

CREATE TABLE measurements (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  series_id   bigint NOT NULL REFERENCES series ON DELETE CASCADE,
  sensor_id   bigint REFERENCES sensors ON DELETE SET NULL,
  value       double precision NOT NULL,
  measured_at timestamptz NOT NULL
);
CREATE INDEX measurements_series_time_idx ON measurements (series_id, measured_at);
CREATE INDEX measurements_time_idx ON measurements (measured_at);
CREATE INDEX measurements_sensor_time_idx ON measurements (sensor_id, measured_at);
