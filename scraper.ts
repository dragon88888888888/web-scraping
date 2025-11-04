import { chromium, Browser, Page } from 'playwright';
import * as fs from 'fs';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import * as path from 'path';

// Cargar variables de entorno manualmente
function loadEnv() {
  const envPath = path.join(process.cwd(), '.env.local');
  if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, 'utf-8');
    envContent.split('\n').forEach(line => {
      const trimmedLine = line.trim();
      if (trimmedLine && !trimmedLine.startsWith('#')) {
        const [key, ...valueParts] = trimmedLine.split('=');
        const value = valueParts.join('=').trim();
        if (key && value) {
          process.env[key.trim()] = value;
        }
      }
    });
  }
}

// Cargar .env al inicio
loadEnv();

// Types
interface Tour {
  title: string;
  slug: string;
  imageUrl: string;
  mapImageUrl: string;
  duration: {
    days: number;
    nights: number;
  };
  price: {
    currency: string;
    amount: string;
    rawAmount: number;
  };
  location: {
    city: string;
    country: string;
  };
  provider: string;
  departureDates: string[];
  detailsUrl: string;
  requestUrl: string;
}

interface TripInsert {
  title: string;
  slug: string;
  description: string;
  duration_days: number;
  price_from: number;
  currency_id: number | null;
  image_url: string | null;
  featured: boolean;
  active: boolean;
}

interface TripVariant {
  trip_id: number;
  variant_name: string;
  variant_type: string;
  price_from: number;
  currency_id: number | null;
  specific_details: any;
  original_title: string;
  original_slug: string;
  image_url: string | null;
  active: boolean;
}

interface ScraperOptions {
  maxPages?: number;
  outputFile?: string;
  headless?: boolean;
  saveToSupabase?: boolean;
}

class ViajarLHScraper {
  private browser: Browser | null = null;
  private page: Page | null = null;
  private tours: Tour[] = [];
  private baseUrl = 'https://booking.viajarlh.com';
  private supabase: SupabaseClient | null = null;
  private processedTitles: Set<string> = new Set();
  private currencyMap: Map<string, number> = new Map();

  async initialize(options: ScraperOptions = {}): Promise<void> {
    console.log(' Iniciando navegador...');
    this.browser = await chromium.launch({
      headless: options.headless ?? true
    });
    this.page = await this.browser.newPage();

    // Inicializar Supabase si está habilitado
    if (options.saveToSupabase) {
      await this.initializeSupabase();
    }
  }

  private async initializeSupabase(): Promise<void> {
    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_ANON_KEY;

    if (!supabaseUrl || !supabaseKey) {
      throw new Error(' Faltan las credenciales de Supabase. Verifica tu archivo .env');
    }

    this.supabase = createClient(supabaseUrl, supabaseKey);
    console.log(' Conectado a Supabase');

    // Cargar mapeo de monedas
    await this.loadCurrencyMap();
  }

  private async loadCurrencyMap(): Promise<void> {
    if (!this.supabase) return;

    const { data, error } = await this.supabase
      .from('currencies')
      .select('id, code');

    if (error) {
      console.warn('  No se pudo cargar el mapeo de monedas:', error.message);
      return;
    }

    if (data) {
      data.forEach((currency: any) => {
        this.currencyMap.set(currency.code, currency.id);
      });
      console.log(` Cargadas ${data.length} monedas`);
    }
  }

  async scrapeAllTours(options: ScraperOptions = {}): Promise<Tour[]> {
    if (!this.page) throw new Error('Browser not initialized');

    const maxPages = options.maxPages ?? 199; // Página tiene 199 páginas según el WebFetch

    console.log(` Scrapeando hasta ${maxPages} páginas...`);

    for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
      console.log(`\n Página ${pageNum}/${maxPages}`);

      const url = `${this.baseUrl}/es/tour/explorer/page/${pageNum}`;
      await this.page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });

      // Esperar a que la página cargue completamente
      try {
        await this.page.waitForSelector('a[href*="/tour/"][href*=".html"]', { timeout: 10000 });
      } catch (e) {
        console.log('  No se encontraron tours en esta página...');
        continue;
      }

      // Hacer scroll para activar el lazy loading de las imágenes
      await this.page.evaluate(async () => {
        await new Promise<void>((resolve) => {
          let totalHeight = 0;
          const distance = 100;
          const timer = setInterval(() => {
            const scrollHeight = document.body.scrollHeight;
            window.scrollBy(0, distance);
            totalHeight += distance;

            if (totalHeight >= scrollHeight) {
              clearInterval(timer);
              resolve();
            }
          }, 100);
        });
      });

      // Esperar un poco más para que se carguen las imágenes
      await this.delay(6000);

      // Extraer datos de la página actual
      const pageTours = await this.extractToursFromPage();

      // Guardar en Supabase si está habilitado
      if (options.saveToSupabase && this.supabase) {
        await this.saveToursToSupabase(pageTours);
      }

      this.tours.push(...pageTours);

      console.log(` Extraídos ${pageTours.length} tours (Total: ${this.tours.length})`);

      // Pequeña pausa para no saturar el servidor
      await this.delay(1000);
    }

    return this.tours;
  }

  private async saveToursToSupabase(tours: Tour[]): Promise<void> {
    if (!this.supabase) return;

    let insertedTripsCount = 0;
    let insertedVariantsCount = 0;
    let skippedCount = 0;

    for (const tour of tours) {
      // Verificar duplicados exactos por título original
      if (this.processedTitles.has(tour.title)) {
        skippedCount++;
        continue;
      }

      // Marcar como procesado
      this.processedTitles.add(tour.title);

      // Normalizar título para obtener tour base y variante
      const { baseTitle, variantInfo } = this.normalizeTitle(tour.title);
      const baseSlug = this.generateSlugFromTitle(baseTitle);

      // Buscar si ya existe el tour base
      const { data: existingTrip } = await this.supabase
        .from('trips')
        .select('id, price_from')
        .eq('slug', baseSlug)
        .single();

      let tripId: number;

      if (existingTrip) {
        // El tour base ya existe
        tripId = existingTrip.id;

        // Actualizar precio si esta variante es más barata
        if (tour.price.rawAmount < existingTrip.price_from) {
          await this.supabase
            .from('trips')
            .update({
              price_from: tour.price.rawAmount,
              image_url: tour.imageUrl && !tour.imageUrl.includes('none.jpg') ? tour.imageUrl : existingTrip.id
            })
            .eq('id', tripId);
          console.log(`  Precio actualizado para: ${baseTitle} (${tour.price.currency} ${tour.price.amount})`);
        }
      } else {
        // Crear nuevo tour base
        const tripData: TripInsert = {
          title: baseTitle,
          slug: baseSlug,
          description: this.generateDescription(tour),
          duration_days: tour.duration.days,
          price_from: tour.price.rawAmount,
          currency_id: this.currencyMap.get(tour.price.currency) || null,
          image_url: tour.imageUrl && !tour.imageUrl.includes('none.jpg') ? tour.imageUrl : null,
          featured: false,
          active: true
        };

        const { data: newTrip, error } = await this.supabase
          .from('trips')
          .insert(tripData)
          .select('id')
          .single();

        if (error) {
          console.error(` Error insertando tour base "${baseTitle}":`, error.message);
          continue;
        }

        tripId = newTrip!.id;
        insertedTripsCount++;
        console.log(` Guardado tour base: ${baseTitle}`);
      }

      // Determinar si tiene variantes (no es el tour genérico)
      const hasVariantInfo = Object.keys(variantInfo).length > 0;

      if (hasVariantInfo) {
        // Crear nombre de variante
        let variantName = '';
        if (variantInfo.departure_day) variantName += `Salida ${variantInfo.departure_day}`;
        if (variantInfo.category) variantName += (variantName ? ' - ' : '') + `Categoría ${variantInfo.category}`;
        if (variantInfo.accommodation) variantName += (variantName ? ' - ' : '') + variantInfo.accommodation;
        if (variantInfo.days_in_title) variantName += (variantName ? ' - ' : '') + variantInfo.days_in_title;

        // Verificar si esta variante ya existe
        const { data: existingVariant } = await this.supabase
          .from('trip_variants')
          .select('id')
          .eq('trip_id', tripId)
          .eq('original_slug', tour.slug)
          .single();

        if (!existingVariant) {
          // Insertar variante
          const variantData: TripVariant = {
            trip_id: tripId,
            variant_name: variantName || 'Variante estándar',
            variant_type: this.getVariantType(variantInfo),
            price_from: tour.price.rawAmount,
            currency_id: this.currencyMap.get(tour.price.currency) || null,
            specific_details: variantInfo,
            original_title: tour.title,
            original_slug: tour.slug,
            image_url: tour.imageUrl && !tour.imageUrl.includes('none.jpg') ? tour.imageUrl : null,
            active: true
          };

          const { error: variantError } = await this.supabase
            .from('trip_variants')
            .insert(variantData);

          if (variantError) {
            console.error(` Error insertando variante "${variantName}":`, variantError.message);
          } else {
            insertedVariantsCount++;
            console.log(`   Variante: ${variantName} (${tour.price.currency} ${tour.price.amount})`);
          }
        } else {
          skippedCount++;
        }
      }
    }

    console.log(` Tours base: ${insertedTripsCount} | Variantes: ${insertedVariantsCount} | Omitidos: ${skippedCount}`);
  }

  private generateDescription(tour: Tour): string {
    const parts = [];

    if (tour.location.city && tour.location.country) {
      parts.push(`Descubre ${tour.location.city}, ${tour.location.country}.`);
    }

    if (tour.duration.days > 0) {
      parts.push(`Tour de ${tour.duration.days} días y ${tour.duration.nights} noches.`);
    }

    if (tour.price.rawAmount > 0) {
      parts.push(`Desde ${tour.price.currency} ${tour.price.amount}.`);
    }

    return parts.length > 0 ? parts.join(' ') : 'Tour disponible.';
  }

  private normalizeTitle(title: string): { baseTitle: string; variantInfo: any } {
    let baseTitle = title;
    const variantInfo: any = {};

    // Detectar y extraer día de salida
    const dayMatch = title.match(/salida\s+(Lunes|Martes|Mi[eé]rcoles|Jueves|Viernes|S[aá]bado|Domingo)/i);
    if (dayMatch) {
      variantInfo.departure_day = dayMatch[1];
      baseTitle = baseTitle.replace(/,?\s*salida\s+(Lunes|Martes|Mi[eé]rcoles|Jueves|Viernes|S[aá]bado|Domingo)/gi, '');
    }

    // Detectar y extraer categoría
    const categoryMatch = title.match(/Categor[ií]a\s+(Turista|1a|Primera|Superior|Lujo|[\d]\*?)/i);
    if (categoryMatch) {
      variantInfo.category = categoryMatch[1];
      baseTitle = baseTitle.replace(/[-\s]*Categor[ií]a\s+(Turista|1a|Primera|Superior|Lujo|[\d]\*?)/gi, '');
    }

    // Detectar y extraer número de días/noches en el título (no confundir con la duración)
    const daysInTitleMatch = title.match(/(\d+)\s*D[ií]as?\s*\/?\s*(\d+)\s*Noches?/i);
    if (daysInTitleMatch) {
      variantInfo.days_in_title = `${daysInTitleMatch[1]} Días / ${daysInTitleMatch[2]} Noches`;
      baseTitle = baseTitle.replace(/\s*-?\s*\d+\s*D[ií]as?\s*\/?\s*\d+\s*Noches?/gi, '');
    }

    // Detectar alojamiento específico
    const accommodationMatch = title.match(/con Alojamiento en ([^-,]+)/i);
    if (accommodationMatch) {
      variantInfo.accommodation = accommodationMatch[1].trim();
    }

    // Limpiar título base
    baseTitle = baseTitle
      .replace(/\s*-\s*$/, '') // Guiones finales
      .replace(/\s+/g, ' ')    // Espacios múltiples
      .trim();

    return { baseTitle, variantInfo };
  }

  private generateSlugFromTitle(title: string): string {
    return title
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '') // Eliminar acentos
      .replace(/[^a-z0-9\s-]/g, '')    // Solo letras, números, espacios y guiones
      .replace(/\s+/g, '-')            // Espacios a guiones
      .replace(/-+/g, '-')             // Múltiples guiones a uno
      .replace(/^-|-$/g, '');          // Guiones al inicio/final
  }

  private getVariantType(variantInfo: any): string {
    if (variantInfo.departure_day) return 'departure_day';
    if (variantInfo.category) return 'category';
    if (variantInfo.accommodation) return 'accommodation';
    if (variantInfo.days_in_title) return 'duration_variant';
    return 'other';
  }

  private async extractToursFromPage(): Promise<Tour[]> {
    if (!this.page) throw new Error('Page not initialized');

    return await this.page.evaluate(() => {
      const tours: any[] = [];
      const processedUrls = new Set<string>();

      // Buscar todos los enlaces que apuntan a tours (terminan en .html)
      const tourLinks = document.querySelectorAll('a[href*="/tour/"][href*=".html"]');

      tourLinks.forEach((linkElement) => {
        try {
          const anchor = linkElement as HTMLAnchorElement;
          const detailsUrl = anchor.href;

          // Evitar duplicados
          if (processedUrls.has(detailsUrl)) return;
          processedUrls.add(detailsUrl);

          // Buscar el contenedor más cercano que contiene toda la información del tour
          let cardElement: Element | null = anchor.closest('div[class*="col-"]');
          if (!cardElement) {
            // Fallback: subir hasta encontrar un div que tenga tanto imagen como texto
            let parent = anchor.parentElement;
            let attempts = 0;
            while (parent && attempts < 10) {
              const hasImage = parent.querySelector('img');
              const hasHeading = parent.querySelector('h4, h3, h5');
              if (hasImage && hasHeading) {
                cardElement = parent;
                break;
              }
              parent = parent.parentElement;
              attempts++;
            }
            if (!cardElement) cardElement = anchor.parentElement;
          }

          if (!cardElement) return;

          const slug = detailsUrl.split('/tour/')[1]?.replace('.html', '') || '';

          // Extraer título - buscar en h4 principalmente
          const titleElement = cardElement.querySelector('h4');
          const title = titleElement?.textContent?.trim() || '';

          // Extraer imagen principal
          const imgElement = cardElement.querySelector('img[alt]') as HTMLImageElement;
          const imageUrl = imgElement?.src || '';

          // Extraer toda la información de texto
          const allText = cardElement.textContent || '';

          // Extraer duración
          const daysMatch = allText.match(/(\d+)\s*Días?/i);
          const nightsMatch = allText.match(/(\d+)\s*Noches?/i);

          // Extraer precio - buscar patrón "USD XXX.XX" o "EUR XXX.XX"
          const priceMatch = allText.match(/(USD|EUR|MXN)\s*([\d,]+\.?\d*)/i);
          const currency = priceMatch ? priceMatch[1] : 'USD';
          const amount = priceMatch ? priceMatch[2] : '0';
          const rawAmount = priceMatch ? parseFloat(priceMatch[2].replace(/,/g, '')) : 0;

          // Extraer ubicación - buscar patrón "Ciudad, País"
          const locationLines = allText.split('\n').map(l => l.trim()).filter(l => l.length > 0);
          let city = '';
          let country = '';

          for (const line of locationLines) {
            // Buscar líneas que contengan comas y no sean precios
            if (line.includes(',') && !line.includes('USD') && !line.includes('EUR') && !line.includes('MXN')) {
              const parts = line.split(',');
              if (parts.length >= 2) {
                // Extraer ciudad y país
                const cityPart = parts[0].trim();
                const countryPart = parts[parts.length - 1].trim().replace('.', '');

                // Validar que no sean textos largos
                if (cityPart.split(' ').length <= 3 && countryPart.split(' ').length <= 3) {
                  city = cityPart.replace(/^(Inicio:|Finaliza:)/i, '').trim();
                  country = countryPart;
                  break;
                }
              }
            }
          }

          // URL de solicitud - buscar el botón "Solicitar"
          const requestLink = cardElement.querySelector('a[href*="tour-process"]') as HTMLAnchorElement;
          const requestUrl = requestLink?.href || '';

          const tour = {
            title,
            slug,
            imageUrl,
            mapImageUrl: '',
            duration: {
              days: daysMatch ? parseInt(daysMatch[1]) : 0,
              nights: nightsMatch ? parseInt(nightsMatch[1]) : 0
            },
            price: {
              currency,
              amount,
              rawAmount
            },
            location: {
              city,
              country
            },
            provider: '',
            departureDates: [],
            detailsUrl,
            requestUrl
          };

          // Solo agregar si tiene título válido
          if (tour.title && tour.title.length > 3 && tour.detailsUrl) {
            tours.push(tour);
          }
        } catch (error: any) {
          console.error('Error procesando tour:', error.message);
        }
      });

      return tours;
    });
  }

  async saveToFile(filename: string): Promise<void> {
    const data = JSON.stringify(this.tours, null, 2);
    fs.writeFileSync(filename, data, 'utf-8');
    console.log(`\n Datos guardados en: ${filename}`);
    console.log(` Total de tours extraídos: ${this.tours.length}`);
  }

  async close(): Promise<void> {
    if (this.browser) {
      await this.browser.close();
      console.log(' Navegador cerrado');
    }
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// Función principal
async function main() {
  const scraper = new ViajarLHScraper();

  try {
    // Configurar opciones
    const options = {
      headless: false, // Cambiar a true para modo headless
      maxPages: 5, // Número de páginas a scrapear (máximo 199)
      saveToSupabase: true // Activar para guardar en Supabase
    };

    await scraper.initialize(options);

    // Scrape y guarda directamente en Supabase
    await scraper.scrapeAllTours(options);

    // Opcionalmente guardar también en JSON
    await scraper.saveToFile('tours.json');
  } catch (error) {
    console.error(' Error durante el scraping:', error);
  } finally {
    await scraper.close();
  }
}

// Ejecutar
main();
