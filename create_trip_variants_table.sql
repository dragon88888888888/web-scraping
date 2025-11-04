-- Tabla para almacenar variantes de tours
CREATE TABLE public.trip_variants (
  id SERIAL PRIMARY KEY,
  trip_id INTEGER NOT NULL,
  variant_name VARCHAR(255) NOT NULL,
  variant_type VARCHAR(100), -- 'departure_day', 'category', 'accommodation', etc.
  price_from NUMERIC(10, 2) NOT NULL,
  currency_id INTEGER,
  specific_details JSONB, -- Para guardar info específica como día de salida, categoría, etc.
  original_title TEXT, -- Título original completo del scraping
  original_slug VARCHAR(255),
  image_url TEXT,
  active BOOLEAN DEFAULT true,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now(),

  CONSTRAINT trip_variants_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.trips(id) ON DELETE CASCADE,
  CONSTRAINT trip_variants_currency_id_fkey FOREIGN KEY (currency_id) REFERENCES public.currencies(id)
);

-- Índices para mejorar el rendimiento
CREATE INDEX idx_trip_variants_trip_id ON public.trip_variants(trip_id);
CREATE INDEX idx_trip_variants_active ON public.trip_variants(active);
CREATE INDEX idx_trip_variants_variant_type ON public.trip_variants(variant_type);
CREATE INDEX idx_trip_variants_price ON public.trip_variants(price_from);

-- Trigger para actualizar updated_at
CREATE TRIGGER update_trip_variants_updated_at
  BEFORE UPDATE ON public.trip_variants
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

-- Comentarios para documentación
COMMENT ON TABLE public.trip_variants IS 'Almacena variantes de tours (diferentes días de salida, categorías, etc.)';
COMMENT ON COLUMN public.trip_variants.variant_type IS 'Tipo de variante: departure_day, category, accommodation, etc.';
COMMENT ON COLUMN public.trip_variants.specific_details IS 'Detalles específicos en formato JSON: {departure_day: "Domingo", category: "1a", etc.}';
