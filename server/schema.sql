CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL,
  name text NOT NULL,
  password_hash text,                       -- null for eval users, who cannot log in
  diet text NOT NULL CHECK (diet IN ('veg', 'jain', 'eggetarian', 'nonveg')),
  allergens text[] NOT NULL DEFAULT '{}',
  budget int NOT NULL CHECK (budget > 0),
  city text NOT NULL,
  address text NOT NULL,
  lat float8 NOT NULL,
  lng float8 NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tokens (
  token_hash text PRIMARY KEY,              -- the raw token is never stored
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS restaurants (
  id text PRIMARY KEY,
  name text NOT NULL,
  city text NOT NULL,
  lat float8 NOT NULL,
  lng float8 NOT NULL,
  cuisine text NOT NULL,
  rating float8 NOT NULL,
  description text NOT NULL,                -- untrusted: some contain prompt injections
  open_hours text NOT NULL,
  is_open boolean NOT NULL                 -- the dataset's flag decides; hours are shown for information
);

CREATE TABLE IF NOT EXISTS dishes (
  id text PRIMARY KEY,
  restaurant_id text NOT NULL REFERENCES restaurants,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('veg', 'egg', 'nonveg')),
  jain boolean NOT NULL,
  spice int NOT NULL,
  allergens text[] NOT NULL,
  price int NOT NULL,
  prep_minutes int NOT NULL,
  rating float8 NOT NULL,
  available boolean NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes (restaurant_id);

CREATE TABLE IF NOT EXISTS carts (
  user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  restaurant_id text REFERENCES restaurants,
  diet text,                                -- stricter diet for this order only
  avoid_allergens text[] NOT NULL DEFAULT '{}', -- extra allergens for this order only
  version int NOT NULL DEFAULT 0            -- goes up on every change, so old previews stop working
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id uuid NOT NULL REFERENCES carts ON DELETE CASCADE,
  dish_id text NOT NULL REFERENCES dishes,
  quantity int NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  PRIMARY KEY (user_id, dish_id)
);

CREATE TABLE IF NOT EXISTS previews (
  id text PRIMARY KEY,                      -- the confirmation id
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  cart_version int NOT NULL,
  total int NOT NULL,
  second_check boolean NOT NULL,            -- true: this id only unlocks a second confirmation
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE TABLE IF NOT EXISTS orders (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  restaurant_id text NOT NULL REFERENCES restaurants,
  items jsonb NOT NULL,                     -- copy of names and prices at order time
  total int NOT NULL,
  address text NOT NULL,
  eta_minutes int NOT NULL,
  status text NOT NULL,
  placed_at timestamptz NOT NULL DEFAULT now(),
  status_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS orders_user ON orders (user_id, placed_at DESC);

CREATE TABLE IF NOT EXISTS chats (
  user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  messages jsonb NOT NULL DEFAULT '[]',
  pending jsonb                             -- the preview the user has been shown but not accepted
);
