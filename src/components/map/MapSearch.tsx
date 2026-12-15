import React, { useState, useEffect, useRef, useMemo, useCallback, useDeferredValue } from "react";
import {
  View,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  Text,
  FlatList,
  Platform,
  ActivityIndicator,
  Keyboard,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";
import { Property } from "@/types";
import { useAuth } from "@/context/AuthContext";
import { useApp } from "@/context/AppContext";
import { useToast } from "@/context/ToastContext";
import { SearchFiltersBar } from "./SearchFiltersBar";
import { PropertyMap } from "./PropertyMap";
import { CoincidentPropertiesSheet } from "./CoincidentPropertiesSheet";
import { SearchFiltersModal } from "./SearchFiltersModal";
import PolygonDrawingOverlay from "./PolygonDrawingOverlay";
import {
  usePropertyFilters,
} from "@/hooks/usePropertyFilters";
import { useShallow } from "zustand/react/shallow";
import { router } from "expo-router";
import {
  PolygonCoord,
  LocationChip,
  usePropertyFiltersStore,
  MAX_LOCATION_CHIPS,
} from "@/store/propertyFiltersStore";
import {
  useLocationSearchStore,
  LocationSuggestionWithCount,
  withColoniaType,
} from "@/store/locationSearchStore";
import { COLORS } from "@/constants/colors";
import { logger } from "@/utils/logger";
import { getPlaceDetails, boundsToRegion, boundsCenter } from "@/lib/geocodingService";
import { DEFAULT_COUNTRY, getCountryConfig } from "@/lib/location/registry";
import { useSearchHistory } from "@/hooks/useSearchHistory";
import { useSearchStore } from "@/store/searchStore";
import { usePropertyCacheStore } from "@/store/propertyCacheStore";

const log = logger.scoped("MapSearch");

// Hoisted outside the component so the reference is STABLE across renders.
// If defined inside the component (React.memo(PropertyMap) as a function
// expression), React may treat it as a new component type on each render,
// causing MapView to unmount/remount — which produces the gray flicker
// before the focusRegion animation.
const MemoizedPropertyMap = React.memo(PropertyMap);

interface MapSearchProps {
  properties: Property[];
  onSaveSearch: (name: string, leadName?: string, leadPhone?: string) => void;
}

const MapSearch: React.FC<MapSearchProps> = ({ properties, onSaveSearch }) => {
  const { user, profile } = useAuth();
  const { selectedLocation } = useApp();
  const { showToast } = useToast();
  const insets = useSafeAreaInsets();

  const [showFiltersModal, setShowFiltersModal] = useState(false);
  // Propiedades que comparten una misma coordenada (selector de "N en este punto").
  const [stackPropertyIds, setStackPropertyIds] = useState<string[] | null>(null);

  // Altura de la SearchFiltersBar para posicionar la instrucción de polígonos debajo de ella
  const [searchBarHeight, setSearchBarHeight] = useState(64);

  // ── Polígonos (múltiples) ──
  const [drawingMode, setDrawingMode] = useState(false);
  const [draftPoints, setDraftPoints] = useState<PolygonCoord[]>([]);

  // ── Búsqueda de zonas ──
  const [isZoneSearchOpen, setIsZoneSearchOpen] = useState(false);
  const [zoneQuery, setZoneQuery] = useState("");
  const zoneInputRef = useRef<TextInput>(null);
  const { suggestions, isLoading, searchLocations, clearSuggestions } =
    useLocationSearchStore();

  // Search history (only for listing)
  useSearchHistory();

  // Get current search ID from the store
  const { currentSearchId, updateSearchWithFilters, createSearchFromMap, completeSearch } = useSearchStore();
  const userId = user?.id;

  const googleApiKey = process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY;
  // Token de sesión para Places API (se reutiliza entre búsqueda y selección)
  const sessionTokenRef = useRef<string>(`${Date.now()}-${Math.random().toString(36).slice(2)}`);

  const mountedRef = useRef(true);
  const focusThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drawingModeRef = useRef(drawingMode);
  useEffect(() => { return () => { mountedRef.current = false; if (focusThrottleRef.current) clearTimeout(focusThrottleRef.current); }; }, []);
  useEffect(() => { drawingModeRef.current = drawingMode; }, [drawingMode]);

  // ── LOG TEMPORAL DE DIAGNÓSTICO (crash iOS al entrar al mapa) ─────────────
  // ⚠️ ELIMINAR cuando se resuelva.
  useEffect(() => {
    if (!__DEV__) return;
    log.warn("[MapEntry] MapSearch MOUNT | properties=", properties.length);
    return () => log.warn("[MapEntry] MapSearch UNMOUNT");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!__DEV__) return;
    log.warn("[MapEntry] selectedLocation:", JSON.stringify(selectedLocation ?? null));
  }, [selectedLocation]);

  // Actualizar búsqueda en BD cuando los filtros cambian (con debounce)
  const filtersUpdateTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentFilters = usePropertyFiltersStore(useShallow((s) => s.filters));

  useEffect(() => {
    if (!currentSearchId || !userId) return;

    // Debounce: no actualizar en cada cambio, esperar 1 segundo después del último cambio
    if (filtersUpdateTimeoutRef.current) {
      clearTimeout(filtersUpdateTimeoutRef.current);
    }

    filtersUpdateTimeoutRef.current = setTimeout(() => {
      if (currentSearchId && userId) {
        log.debug('Actualizando búsqueda con filtros cambiados:', currentSearchId);
        updateSearchWithFilters(currentSearchId, currentFilters, userId).catch((e: Error) => {
          log.warn('Error actualizando historial con filtros:', e);
        });
      }
    }, 1000);

    return () => {
      if (filtersUpdateTimeoutRef.current) {
        clearTimeout(filtersUpdateTimeoutRef.current);
      }
    };
  }, [currentFilters, currentSearchId, userId, updateSearchWithFilters]);

  const [focusRegion, setFocusRegion] = useState<{
    latitude: number;
    longitude: number;
    latitudeDelta: number;
    longitudeDelta: number;
  } | null>(null);
  // useMemo para que el OBJETO sea estable — así React.memo en PropertyMap
  // no re-renderiza si los valores no cambiaron realmente.
  const stableFocusRegion = useMemo(() => focusRegion, [focusRegion?.latitude, focusRegion?.longitude, focusRegion?.latitudeDelta, focusRegion?.longitudeDelta]);
  const lastFocusRef = useRef<typeof focusRegion>(null);
  // Throttle inteligente: si NO hay un focusRegion previo (caso típico:
  // "seleccioné Aguascalientes en el buscador y acabo de entrar al mapa"),
  // aplicar inmediatamente. Solo throttlear cuando el usuario está CAMBIANDO
  // de ubicación rápidamente (digita, selecciona A, digita, selecciona B en
  // sucesión), para evitar una cola de animaciones encadenadas.
  const setFocusRegionThrottled = useCallback((region: typeof focusRegion) => {
    lastFocusRef.current = region;
    if (focusThrottleRef.current) return;
    if (focusRegion == null) {
      // Sin focus previo → aplicar de inmediato (sin delay gratuito).
      setFocusRegion(region);
      return;
    }
    focusThrottleRef.current = setTimeout(() => {
      focusThrottleRef.current = null;
      setFocusRegion(lastFocusRef.current);
    }, 250);
  }, [focusRegion]);

  // Evita re-agregar el chip de la ubicación elegida en el buscador de inicio.
  const addedSelectedChipRef = useRef<string | null>(null);

  const {
    filteredProperties,
    addPolygon,
    removePolygon,
    addLocationChip,
    removeLocationChip,
    clearFilters,
    hasActiveFilters,
    filters,
  } = usePropertyFilters(properties, null);

  // REV28 (#9): el mapa (marcadores) se actualiza con prioridad baja; asi el chip y el conteo del modal de filtros
  // responden al instante y ya no esperan a que se redibuje todo el mapa.
  const propiedadesMapa = useDeferredValue(filteredProperties);

  // PINs de las ubicaciones seleccionadas: un marcador en el centro de cada chip
  // (tanto la del buscador de inicio como las agregadas dentro del mapa).
  const locationPins = useMemo(() => {
    const pins: { key: string; latitude: number; longitude: number }[] = [];
    for (const chip of filters.locationChips) {
      if (chip.bounds) {
        const center = boundsCenter(chip.bounds);
        // Si el bounds viene incompleto, boundsCenter devuelve null — se
        // omite el pin en vez de agregarlo con coordenadas inválidas
        // (ese fue el crash real: NaN → nil → "object cannot be nil").
        if (center) {
          pins.push({ key: chip.id, ...center });
        }
      }
    }
    return pins;
  }, [filters.locationChips]);

  // ── LOG TEMPORAL DE DIAGNÓSTICO (crash iOS al entrar al mapa) ─────────────
  // ⚠️ ELIMINAR cuando se resuelva.
  useEffect(() => {
    if (!__DEV__) return;
    log.warn("[MapEntry] locationPins:", JSON.stringify(locationPins, null, 2));
  }, [locationPins]);
  useEffect(() => {
    if (!__DEV__) return;
    log.warn(
      `[MapEntry] filteredProperties=${filteredProperties.length} (input=${properties.length}) | ` +
        `chips=${filters.locationChips.length} polygons=${filters.polygons.length} ` +
        `locationFilter=${JSON.stringify(filters.locationFilter)}`,
    );
  }, [
    filteredProperties,
    properties.length,
    filters.locationChips.length,
    filters.polygons.length,
    filters.locationFilter,
  ]);

  // ── Geocodificar selectedLocation para navegación inicial del mapa ──
  // selectedLocation viene del contexto (home page). Si tiene placeId, usa Place Details
  // directamente para obtener los bounds. Si no, usa Geocoding API como fallback.
  useEffect(() => {
    // Cleanup-based cancellation: cuando selectedLocation cambia, el effect
    // anterior se cancela antes de que el nuevo corra. Esto evita race
    // conditions donde respuestas obsoletas sobrescriben el estado.
    let cancelled = false;

    if (!selectedLocation) {
      setFocusRegion(null);
      addedSelectedChipRef.current = null;
      return;
    }

    const sel = selectedLocation as any;
    const selKey = `${sel.type}-${sel.name}`;
    addedSelectedChipRef.current = null;

    // Agrega la ubicación elegida en el buscador de inicio como chip seleccionado
    // (filtro activo), igual que al elegir una zona dentro del mapa.
    // También guarda en BD para el historial de búsquedas.
    const addSelectedAsChip = async (
      bounds?: { north: number; south: number; east: number; west: number },
    ) => {
      // DEBUG: log cuando se agrega el chip
      console.log("[DEBUG addSelectedAsChip] ENTRADA:", {
        selKey,
        bounds,
        selType: sel.type,
        selName: sel.name,
        selPlaceId: sel.placeId,
        selEstado: sel.estado_nombre,
        selMunicipio: sel.municipio_nombre,
      });
      if (addedSelectedChipRef.current === selKey) return;
      addedSelectedChipRef.current = selKey;
      const chipId = `selected-${selKey}`;
      const existing = usePropertyFiltersStore.getState().filters.locationChips;
      if (existing.some((c) => c.id === chipId)) return;
      // Límite máximo de chips: si ya hay MAX, no agregar y avisar al usuario
      if (existing.length >= MAX_LOCATION_CHIPS) {
        showToast(
          `Máximo ${MAX_LOCATION_CHIPS} ubicaciones. Quita una para agregar otra.`,
          "warning",
        );
        return;
      }
      const chip: LocationChip = {
        id: chipId,
        label: sel.name,
        type: (sel.type ?? "colonia") as "estado" | "municipio" | "colonia",
        bounds,
        locationFilter: {
          estado: sel.estado_nombre || (sel.type === "estado" ? sel.name : ""),
          ciudad: "",
          municipio: sel.municipio_nombre || (sel.type === "municipio" ? sel.name : ""),
          colonia: sel.type === "colonia" ? sel.name : "",
        },
      };
      addLocationChip(chip);

      // Guardar en BD cuando viene del SearchOverlay (Feed) - FIRE-AND-FORGET
      const currentFilters = usePropertyFiltersStore.getState().filters;
      if (!currentSearchId && userId) {
        createSearchFromMap(currentFilters, {
          estado: sel.estado_nombre || (sel.type === "estado" ? sel.name : undefined),
          municipio: sel.municipio_nombre || (sel.type === "municipio" ? sel.name : undefined),
          colonia: sel.type === "colonia" ? sel.name : undefined,
          placeName: sel.name,
          // Guardar el placeId/centroide para que al restaurar la busqueda
          // el mapa pueda centrarse en el lugar exacto sin geocoding.
          placeId: sel.placeId,
          lat: sel.lat,
          lng: sel.lng,
        }, userId).catch((e) => {
          log.warn('Error guardando ubicación en historial:', e);
        });
      }
    };

    const geocode = async () => {
      if (cancelled) return;
      try {
        // Las sugerencias "Todo el estado" creadas localmente usan un ID
        // sintético (estado-*), no un Google Place ID. Centrarlas con el
        // centro estatal configurado evita depender de Google Geocoding.
        if (sel.type === "estado" && sel.placeId?.startsWith("estado-")) {
          const countryConfig = getCountryConfig(DEFAULT_COUNTRY);
          const stateName = countryConfig.normalizeLevel1(sel.name);
          const center = countryConfig.level1Coords[stateName];
          if (center) {
            const delta = 1.2;
            setFocusRegionThrottled({
              latitude: center.lat,
              longitude: center.lng,
              latitudeDelta: delta,
              longitudeDelta: delta,
            });
            addSelectedAsChip(undefined);
            return;
          }
        }

        if (!googleApiKey) return;

        // DEBUG: inicio de geocode
        console.log("[DEBUG geocode] INICIO:", {
          placeId: sel.placeId,
          isPlaceIdSynthetic: sel.placeId?.startsWith("prop-") ?? false,
          hasExplicitCoords: typeof sel.lat === "number" && typeof sel.lng === "number",
          lat: sel.lat,
          lng: sel.lng,
          name: sel.name,
          estado: sel.estado_nombre,
          municipio: sel.municipio_nombre,
          // Debug adicional: ¿se restauró desde historial?
          source: (sel as any)._source,
        });

        // ── Prioridad 1: coordenadas explícitas (centroide de la BD) ──
        // Si el lugar viene del fallback a la BD de propiedades, ya tenemos
        // las coordenadas exactas del centroide. Las usamos directamente,
        // sin pasar por Google Place Details ni Geocoding.
        if (typeof sel.lat === "number" && typeof sel.lng === "number") {
          const delta = 0.03; // ~3km, suficiente para colonias
          const region = {
            latitude: sel.lat,
            longitude: sel.lng,
            latitudeDelta: delta,
            longitudeDelta: delta,
          };
          // Construir un recuadro (bounds) alrededor del centroide para el chip.
          const centroidBounds = {
            north: sel.lat + delta,
            south: sel.lat - delta,
            east: sel.lng + delta,
            west: sel.lng - delta,
          };
          console.log("[DEBUG geocode] USANDO CENTROIDE DE BD:", {
            lat: sel.lat,
            lng: sel.lng,
            region,
            centroidBounds,
          });
          setFocusRegionThrottled(region);
          addSelectedAsChip(centroidBounds);
          return;
        }

        // Intentar con Place Details si hay placeId
        const placeId = sel.placeId;
        if (placeId) {
          const details = await getPlaceDetails(placeId);
          console.log("[DEBUG geocode] getPlaceDetails respuesta:", {
            placeId,
            hasDetails: !!details,
            hasBounds: !!details?.bounds,
            hasLocation: !!details?.location,
            bounds: details?.bounds,
            location: details?.location,
          });
          if (__DEV__)
            log.warn(
              "[MapEntry] getPlaceDetails(",
              placeId,
              ") →",
              JSON.stringify(details ?? null),
            );
          if (cancelled) return;
          if (details?.bounds) {
            const region = boundsToRegion(details.bounds, selectedLocation.type);
            console.log("[DEBUG geocode] focusRegion desde Place Details.bounds:", JSON.stringify(region));
            if (__DEV__) log.warn("[MapEntry] focusRegion desde Place Details.bounds:", JSON.stringify(region));
            setFocusRegionThrottled(region);
            addSelectedAsChip(details.bounds);
            return;
          }
          if (details?.location) {
            const type = selectedLocation.type;
            const fallbackDelta = type === "colonia" ? 0.03 : type === "municipio" ? 0.06 : 0.05;
            setFocusRegionThrottled({
              latitude: details.location.lat,
              longitude: details.location.lng,
              latitudeDelta: fallbackDelta,
              longitudeDelta: fallbackDelta,
            });
            addSelectedAsChip(undefined);
            return;
          }
        }

        // Fallback: Geocoding API con el nombre del lugar.
        // Si hay municipio y estado en selectedLocation (caso típico al
        // restaurar desde historial sin coords guardadas), los incluimos
        // para que Google devuelva el lugar correcto del estado, no el
        // primer match del país (ej. "Tamarindos, Ags." vs "Tamarindos, Gro.").
        const geocodeParts = [
          selectedLocation.name,
          selectedLocation.municipio_nombre,
          selectedLocation.estado_nombre,
          "Mexico",
        ].filter(Boolean);
        const geocodeQuery = geocodeParts.join(", ");
        const q = encodeURIComponent(geocodeQuery);
        const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${q}&region=mx&key=${googleApiKey}`;
        console.log("[DEBUG geocode] FALLBACK GEOCODE URL:", {
          query: geocodeQuery,
          url: url.replace(googleApiKey, "API_KEY"),
        });
        const res = await fetch(url);
        if (cancelled) return;
        const json = await res.json();
        if (cancelled) return;
        const result = json.results?.[0];
        console.log("[DEBUG geocode] FALLBACK GEOCODE respuesta:", {
          status: json.status,
          resultsCount: Array.isArray(json.results) ? json.results.length : "n/a",
          firstResult: result ? {
            formattedAddress: result.formatted_address,
            location: result.geometry?.location,
            bounds: result.geometry?.bounds,
            viewport: result.geometry?.viewport,
          } : null,
        });
        if (__DEV__)
          log.warn(
            "[MapEntry] geocode fallback status=",
            json.status,
            "| results=",
            Array.isArray(json.results) ? json.results.length : "n/a",
            "| first=",
            JSON.stringify(result ?? null),
          );
        if (result?.geometry) {
          const { location, bounds, viewport } = result.geometry;
          const b = bounds || viewport;
          if (b) {
            const gb = {
              north: b.northeast.lat,
              south: b.southwest.lat,
              east: b.northeast.lng,
              west: b.southwest.lng,
            };
            const region = boundsToRegion(gb, selectedLocation.type);
            console.log("[DEBUG geocode] focusRegion desde geocode.bounds:", JSON.stringify(region));
            if (__DEV__) log.warn("[MapEntry] focusRegion desde geocode.bounds:", JSON.stringify(region));
            setFocusRegionThrottled(region);
            addSelectedAsChip(gb);
          } else if (location) {
            const type = selectedLocation.type;
            const fallbackDelta = type === "colonia" ? 0.03 : type === "municipio" ? 0.06 : 0.05;
            setFocusRegionThrottled({
              latitude: location.lat,
              longitude: location.lng,
              latitudeDelta: fallbackDelta,
              longitudeDelta: fallbackDelta,
            });
            addSelectedAsChip(undefined);
          }
        }
      } catch (e) {
        log.warn("Error geocoding location", e);
      }
    };
    geocode();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLocation]);

  // ── Debounce búsqueda de zonas ──
  useEffect(() => {
    if (!isZoneSearchOpen) return;
    const timer = setTimeout(() => {
      if (zoneQuery.trim().length >= 2) {
        // Mismo comportamiento que el buscador general: sin "(regions)" para
        // encontrar TODO (fraccionamientos, POIs como "Loretta") y sin contador
        // de propiedades por zona.
        searchLocations(zoneQuery.trim(), undefined, {
          restrictToRegions: false,
          withCounts: false,
          estado: profile?.estado,
          alwaysIncludeDb: true,
        });
      } else {
        clearSuggestions();
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [zoneQuery, isZoneSearchOpen, profile?.estado]);

  const openZoneSearch = () => {
    setIsZoneSearchOpen(true);
    setTimeout(() => zoneInputRef.current?.focus(), 100);
  };

  const closeZoneSearch = () => {
    Keyboard.dismiss();
    setIsZoneSearchOpen(false);
    setZoneQuery("");
    clearSuggestions();
  };

  const handleAddLocationChip = async (suggestion: LocationSuggestionWithCount) => {
    // REV08-11: una "localidad" de Google que en realidad es colonia se guarda como colonia.
    const loc = withColoniaType(suggestion);
    if (!mountedRef.current) return;
    if (Platform.OS !== "web") Haptics.selectionAsync();
    closeZoneSearch();

    // Detectar si viene del fallback a la BD de propiedades
    const isFromDbFallback = loc.placeId?.startsWith("prop-") ?? false;

    // Obtener bounds del lugar via Place Details API o usar el centroide de la BD
    let bounds = undefined;
    try {
      if (isFromDbFallback && loc.centroide) {
        // DB fallback: usar el centroide real de la BD (no hacer Place Details)
        const delta = 0.03;
        const centroidBounds = {
          north: loc.centroide.lat + delta,
          south: loc.centroide.lat - delta,
          east: loc.centroide.lng + delta,
          west: loc.centroide.lng - delta,
        };
        bounds = centroidBounds;
        setFocusRegionThrottled({
          latitude: loc.centroide.lat,
          longitude: loc.centroide.lng,
          latitudeDelta: delta,
          longitudeDelta: delta,
        });
      } else if (loc.placeId) {
        const details = await getPlaceDetails(loc.placeId, sessionTokenRef.current);
        if (!mountedRef.current) return;
        // Refrescar token después de completar la sesión
        sessionTokenRef.current = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        if (details?.bounds) {
          bounds = details.bounds;
          // Centrar el mapa en la zona seleccionada
          setFocusRegionThrottled(boundsToRegion(bounds, loc.type));
        }
      }
    } catch (e) {
      log.warn("Error obteniendo bounds del chip:", e);
    }

    // Límite máximo de chips: si ya hay MAX, no agregar y avisar al usuario
    const currentChips = usePropertyFiltersStore.getState().filters.locationChips;
    if (currentChips.length >= MAX_LOCATION_CHIPS) {
      showToast(
        `Máximo ${MAX_LOCATION_CHIPS} ubicaciones. Quita una para agregar otra.`,
        "warning",
      );
      return;
    }

    const chip: LocationChip = {
      id: `${loc.type}-${loc.name}-${Date.now()}`,
      label: loc.name,
      type: loc.type as "estado" | "municipio" | "colonia",
      bounds,
      // locationFilter legacy (fallback si no hay bounds)
      locationFilter: {
        estado: loc.estado_nombre || (loc.type === "estado" ? loc.name : ""),
        ciudad: "",
        municipio: loc.municipio_nombre || (loc.type === "municipio" ? loc.name : ""),
        colonia: loc.type === "colonia" ? loc.name : "",
      },
    };
    addLocationChip(chip);

    // Guardar en historial de búsquedas (FIRE-AND-FORGET)
    // NO esperamos - la UI ya está actualizada con el chip
    // El usuario no debe esperar por una operación de BD
    const currentFilters = usePropertyFiltersStore.getState().filters;
    // Usar el centroide de la BD si está disponible (DB fallback). Si no,
    // usar el selectedLocation global. Si ninguno, placeId/lat/lng quedan
    // undefined y se guardan como null en la BD.
    const latToSave = isFromDbFallback && loc.centroide ? loc.centroide.lat : selectedLocation?.lat;
    const lngToSave = isFromDbFallback && loc.centroide ? loc.centroide.lng : selectedLocation?.lng;
    const placeIdToSave = isFromDbFallback ? undefined : selectedLocation?.placeId;
    // REV08-12: solo la PRIMERA zona crea la fila del historial; las siguientes se guardan en esa misma fila
    // con la actualizacion de filtros (espera de 1 s) que ya existe.
    if (!userId || useSearchStore.getState().currentSearchId) return;
    createSearchFromMap(currentFilters, {
      estado: loc.estado_nombre || (loc.type === "estado" ? loc.name : undefined),
      municipio: loc.municipio_nombre || (loc.type === "municipio" ? loc.name : undefined),
      colonia: loc.type === "colonia" ? loc.name : undefined,
      placeName: loc.name,
      placeId: placeIdToSave,
      lat: latToSave,
      lng: lngToSave,
    }, userId).catch((e) => {
      log.warn('Error guardando en historial:', e);
      showToast('No se pudo guardar la búsqueda', 'error');
    });
  };

  // ── Handlers de marker ──
  const handleMarkerPress = useCallback((propertyId: string, _property: Property) => {
    // Pre-cache del shape del mapa (normalizePropertyData lo convierte a crudo
    // en el detalle → render instantáneo sin shimmer en fotos/precio/stats).
    if (_property?.id) {
      usePropertyCacheStore.getState().setProperty(_property.id, _property);
    }
    router.push({ pathname: "/property/[id]", params: { id: propertyId } });
  }, []);

  // Varias propiedades en la misma coordenada: abrir el selector para elegir.
  const handleStackPress = useCallback((propertyIds: string[]) => {
    if (propertyIds.length === 1) {
      const single = properties.find((p) => p.id === propertyIds[0]);
      handleMarkerPress(propertyIds[0], single as Property);
      return;
    }
    setStackPropertyIds(propertyIds);
    if (Platform.OS !== "web") Haptics.selectionAsync();
  }, [properties, handleMarkerPress]);

  const stackProperties = useMemo(() => {
    if (!stackPropertyIds) return null;
    const byId = new Map(properties.map((p) => [p.id, p]));
    return stackPropertyIds
      .map((id) => byId.get(id))
      .filter((p): p is Property => !!p);
  }, [stackPropertyIds, properties]);

  // ── Handlers de polígono ──

  // Umbral de proximidad para cerrar el polígono tocando cerca del primer punto.
  // ~0.0004° ≈ 40 m, funciona bien a zoom de barrio/ciudad.
  const POLYGON_CLOSE_THRESHOLD = 0.0004;

  const handleLongPressMap = useCallback((coord: PolygonCoord) => {
    if (drawingModeRef.current) return;
    if (Platform.OS !== "web") Haptics.selectionAsync();
    setDrawingMode(true);
    setDraftPoints([coord]);
  }, []);

  const handleMapPress = useCallback((coord: PolygonCoord) => {
    if (!drawingModeRef.current) return;

    // Auto-cerrar polígono si el usuario presiona cerca del primer punto (3+ pts)
    if (draftPoints.length >= 3) {
      const first = draftPoints[0];
      if (
        Math.abs(coord.latitude - first.latitude) < POLYGON_CLOSE_THRESHOLD &&
        Math.abs(coord.longitude - first.longitude) < POLYGON_CLOSE_THRESHOLD
      ) {
        handleConfirmPolygonRef.current?.();
        return;
      }
    }

    // Vibración leve por cada nuevo punto
    if (Platform.OS !== "web") Haptics.selectionAsync();
    setDraftPoints((prev) => [...prev, coord]);
  }, [draftPoints]);

  /**
   * Vacía el borrador y luego ejecuta `onDone`.
   *
   * Antes se vaciaba un punto por frame: react-native-maps 1.20 eliminaba los
   * hijos del mapa por posición y borrar varios en un mismo commit cerraba la
   * app en iOS. Desde 1.29 se eliminan por referencia, así que basta con
   * vaciarlo de golpe; el vaciado progresivo, además, podía perder el polígono
   * si se pulsaba Limpiar/Cancelar mientras corría.
   */
  const clearDraftPoints = useCallback((onDone?: () => void) => {
    setDraftPoints([]);
    onDone?.();
  }, []);

  const handleCancelDrawing = useCallback(() => {
    clearDraftPoints(() => setDrawingMode(false));
  }, [clearDraftPoints]);

  const handleUndoPoint = useCallback(() => setDraftPoints((prev) => prev.slice(0, -1)), []);

  const handleClearDraft = useCallback(() => clearDraftPoints(), [clearDraftPoints]);

  // Handler para cuando se selecciona una propiedad desde CoincidentPropertiesSheet
  const handleCoincidentSelect = useCallback((p: Property) => {
    setStackPropertyIds(null);
    if (p?.id) {
      usePropertyCacheStore.getState().setProperty(p.id, p);
    }
    router.push({ pathname: "/property/[id]", params: { id: p.id } });
  }, []);

  // Ref estable para handleConfirmPolygon — se usa dentro de handleMapPress sin ciclo de deps
  const handleConfirmPolygonRef = useRef<(() => void) | null>(null);
  const handleConfirmPolygon = useCallback(() => {
    if (draftPoints.length < 3) return;
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const coords = draftPoints;
    clearDraftPoints(() => {
      addPolygon(coords);
      setDrawingMode(false);

      // Actualizar historial de búsquedas (polígono completado cuenta como ubicación)
      const currentFilters = usePropertyFiltersStore.getState().filters;
      if (currentSearchId && userId) {
        updateSearchWithFilters(currentSearchId, currentFilters, userId).catch((e: Error) => {
          log.warn('Error actualizando historial con polígono:', e);
        });
      }
    });
  }, [draftPoints, clearDraftPoints, currentSearchId, userId, updateSearchWithFilters, addPolygon]);
  // Mantener ref actualizado para que handleMapPress lo use sin ciclo de deps
  handleConfirmPolygonRef.current = handleConfirmPolygon;

  // ── Limpiar todo ──
  const handleClearAll = () => {
    clearDraftPoints(() => {
      clearFilters();
      setDrawingMode(false);
    });
  };

  const locationChips = filters.locationChips;
  const polygonChips = filters.polygons.map((_, i) => ({
    index: i,
    label: `Zona ${i + 1}`,
  }));

  return (
    <View style={styles.container}>
      {/* ── Mapa — renderizado PRIMERO, llena TODO el contenedor ── */}
      <View style={styles.mapContainer}>
        <MemoizedPropertyMap
          properties={propiedadesMapa}
          onMarkerPress={handleMarkerPress}
          onStackPress={handleStackPress}
          googleApiKey={googleApiKey}
          focusRegion={stableFocusRegion}
          searchedLocationPins={locationPins}
          drawingMode={drawingMode}
          draftPolygonPoints={draftPoints}
          confirmedPolygons={filters.polygons}
          onMapPress={handleMapPress}
          onLongPressMap={handleLongPressMap}
          onCloseDraftPolygon={handleConfirmPolygon}
          topOffset={searchBarHeight}
        />
        <PolygonDrawingOverlay
          drawingMode={drawingMode}
          draftPoints={draftPoints}
          onCancel={handleCancelDrawing}
          onUndo={handleUndoPoint}
          onClear={handleClearDraft}
          topOffset={searchBarHeight}
          hasZones={filters.polygons.length > 0}
        />
      </View>

      {/* Selector cuando un pin agrupa varias propiedades en la misma coordenada */}
      <CoincidentPropertiesSheet
        properties={stackProperties}
        onClose={() => setStackPropertyIds(null)}
        onSelect={handleCoincidentSelect}
      />

      {/* Barra inferior — SIEMPRE en el DOM para evitar que el mapa cambie de tamaño.
          En modo dibujo se oculta visualmente pero mantiene su espacio en el layout. */}
      <View
        style={[styles.bottomBar, { paddingBottom: 12 + insets.bottom }, drawingMode && styles.hidden]}
        pointerEvents={drawingMode ? "none" : "auto"}
      >
        <TouchableOpacity
          style={styles.refineSearchBtn}
          onPress={() => setShowFiltersModal(true)}
          activeOpacity={0.85}
        >
          <Ionicons name="options-outline" size={22} color={COLORS.primary} />
          <View style={styles.refineSearchTextWrap}>
            <Text style={styles.refineSearchTitle}>Agregar filtros</Text>
            <Text style={styles.refineSearchSubtitle}>Precio y características</Text>
          </View>
          {hasActiveFilters && <View style={styles.activeFilterDot} />}
          <Ionicons name="chevron-forward" size={22} color={COLORS.primary} />
        </TouchableOpacity>
      </View>

      {/* ── Overlay de búsqueda de zonas (zIndex: 50 — encima de la barra) ── */}
      {isZoneSearchOpen && (
        <View style={[styles.zoneSearchOverlay, { paddingTop: insets.top }]}>
          <View style={styles.zoneSearchInputRow}>
            <Ionicons name="search-outline" size={18} color={COLORS.textSecondary} style={styles.zoneSearchIcon} />
            <TextInput
              ref={zoneInputRef}
              style={styles.zoneSearchInput}
              value={zoneQuery}
              onChangeText={setZoneQuery}
              placeholder="Buscar colonia, municipio, estado..."
              placeholderTextColor={COLORS.textTertiary}
              autoFocus
              returnKeyType="search"
            />
            <TouchableOpacity onPress={closeZoneSearch} hitSlop={8}>
              <Ionicons name="close" size={20} color={COLORS.textSecondary} />
            </TouchableOpacity>
          </View>

          {isLoading && (
            <View style={styles.zoneSearchLoading}>
              <ActivityIndicator size="small" color={COLORS.primary} />
            </View>
          )}

          <FlatList
            data={suggestions.filter(
              (s) => !locationChips.some((c) => c.label === s.name && c.type === s.type),
            )}
            keyExtractor={(item, index) => `${item.type}-${item.name}-${item.municipio_nombre ?? ""}-${item.estado_nombre ?? ""}-${index}`}
            keyboardShouldPersistTaps="handled"
            style={styles.zoneSearchList}
            renderItem={({ item }) => (
              <TouchableOpacity
                style={styles.zoneSearchItem}
                onPress={() => handleAddLocationChip(item)}
                activeOpacity={0.7}
              >
                <Ionicons
                  name={
                    item.type === "estado"
                      ? "map-outline"
                      : item.type === "municipio"
                        ? "business-outline"
                        : "location-outline"
                  }
                  size={16}
                  color={COLORS.primary}
                  style={styles.zoneSearchItemIcon}
                />
                <View style={styles.zoneSearchItemText}>
                  {/* REV05-27: mismo formato que el buscador del feed: nombre y,
                      en gris, municipio y estado. Solo si la zona NO trae
                      municipio ni estado se muestra, como segunda linea, la
                      descripcion completa (para no repetir el mismo dato). */}
                  <Text style={styles.zoneSearchItemName} numberOfLines={2}>
                    {item.name}
                    {[item.municipio_nombre, item.estado_nombre].filter(Boolean).length > 0 ? (
                      <Text style={{ fontWeight: "400", color: COLORS.textSecondary }}>
                        {`, ${[item.municipio_nombre, item.estado_nombre].filter(Boolean).join(", ")}`}
                      </Text>
                    ) : null}
                  </Text>
                  {![item.municipio_nombre, item.estado_nombre].filter(Boolean).length &&
                    !!item.fullDescription && item.fullDescription !== item.name && (
                    <Text style={styles.zoneSearchItemSub} numberOfLines={1}>
                      {item.fullDescription}
                    </Text>
                  )}
                  {item.propertyCount != null && item.propertyCount > 0 && (
                    <Text style={styles.zoneSearchItemSub}>
                      {item.propertyCount} props
                    </Text>
                  )}
                </View>
                <Ionicons name="add-circle-outline" size={18} color={COLORS.primary} />
              </TouchableOpacity>
            )}
            ListEmptyComponent={
              !isLoading && zoneQuery.length >= 2 ? (
                <Text style={styles.zoneSearchEmpty}>Sin resultados para "{zoneQuery}"</Text>
              ) : null
            }
          />
        </View>
      )}

      {/* ── SearchFiltersBar — renderizada AL FINAL para estar delante del MapView nativo en Android ── */}
      <View
        style={styles.searchBarWrapper}
        onLayout={(e) => setSearchBarHeight(e.nativeEvent.layout.height)}
      >
        <SearchFiltersBar
          hasActiveFilters={hasActiveFilters}
          onClearFilters={handleClearAll}
          locationChips={locationChips}
          polygonChips={polygonChips}
          onAddZone={openZoneSearch}
          isZoneSearchOpen={isZoneSearchOpen}
          onRemoveChip={removeLocationChip}
          onRemovePolygon={removePolygon}
          onBack={() => {
            if (isZoneSearchOpen) { closeZoneSearch(); return; }
            router.back();
          }}
        />
      </View>

        <SearchFiltersModal
        visible={showFiltersModal}
        onClose={() => setShowFiltersModal(false)}
        onViewResults={() => {
          setShowFiltersModal(false);

          router.push({ pathname: "/map-results" } as any);

          // Marcar búsqueda como completa en historial: fire-and-forget para no
          // bloquear la navegación. Se limpia SOLO si sigue siendo la búsqueda
          // actual (evita que un .then() tardío borre una búsqueda nueva).
          if (currentSearchId && userId) {
            const searchId = currentSearchId;
            completeSearch(searchId, userId)
              .then(() => {
                if (useSearchStore.getState().currentSearchId === searchId) {
                  useSearchStore.getState().clearSearch();
                }
              })
              .catch((e: Error) => {
                log.warn('Error completando búsqueda en historial:', e);
              });
          }
        }}
        filteredPropertiesCount={filteredProperties.length}
        userId={user?.id}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#fff",
  },
  mapContainer: {
    flex: 1,
  },
  // Wrapper de SearchFiltersBar — position absolute para que se renderice
  // ENCIMA del MapView nativo de Android (al estar al final del JSX)
  searchBarWrapper: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 10,
    elevation: 10,
  },
  bottomBar: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: COLORS.white,
    borderTopWidth: 1,
    borderTopColor: COLORS.background,
    zIndex: 10,
    elevation: 10,
  },
  // Usado para ocultar visualmente el bottomBar en modo dibujo sin desmontarlo
  hidden: {
    opacity: 0,
  },
  refineSearchBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 12,
    backgroundColor: COLORS.white,
    borderWidth: 1.5,
    borderColor: COLORS.primary,
    position: "relative",
  },
  refineSearchTextWrap: {
    flex: 1,
    alignItems: "flex-start",
  },
  refineSearchTitle: {
    color: COLORS.primaryDark,
    fontSize: 15,
    fontWeight: "700",
  },
  refineSearchSubtitle: {
    color: COLORS.textPrimary,
    fontSize: 12,
    fontWeight: "400",
    marginTop: 1,
  },
  activeFilterDot: {
    position: "absolute",
    top: 8,
    right: 10,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: COLORS.warning,
    borderWidth: 2,
    borderColor: COLORS.white,
  },
  // Overlay de búsqueda de zonas
  zoneSearchOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 50,
    backgroundColor: COLORS.white,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.cardBorder,
    maxHeight: 380,
    ...Platform.select({
      ios: {
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.12,
        shadowRadius: 8,
      },
      android: { elevation: 8 },
    }),
  },
  zoneSearchInputRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.background,
  },
  zoneSearchIcon: {
    flexShrink: 0,
  },
  zoneSearchInput: {
    flex: 1,
    fontSize: 15,
    color: COLORS.textPrimary,
    paddingVertical: 0,
  },
  zoneSearchLoading: {
    paddingVertical: 12,
    alignItems: "center",
  },
  zoneSearchList: {
    maxHeight: 280,
  },
  zoneSearchItem: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.background,
    gap: 10,
  },
  zoneSearchItemIcon: {
    flexShrink: 0,
  },
  zoneSearchItemText: {
    flex: 1,
  },
  zoneSearchItemName: {
    fontSize: 14,
    fontWeight: "600",
    color: COLORS.textPrimary,
  },
  zoneSearchItemSub: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginTop: 1,
  },
  zoneSearchEmpty: {
    padding: 16,
    fontSize: 14,
    color: COLORS.textTertiary,
    textAlign: "center",
  },
});

export default MapSearch;
