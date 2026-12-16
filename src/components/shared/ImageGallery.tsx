/**
 * ImageGallery - Carrusel de imágenes reutilizable
 *
 * Componente que maneja la visualización de múltiples imágenes
 * en un carrusel horizontal. Actualizado para usar FlatList
 * para mejor rendimiento y fluidez en el scroll.
 *
 * @example
 * <ImageGallery
 *   images={['url1', 'url2', 'url3']}
 *   aspectRatio={1}
 *   showDots={true}
 *   showImageCount={true}
 * />
 */

import React, { useState, useRef, useCallback, useEffect } from "react";
import {
  View,
  StyleSheet,
  Text,
  Dimensions,
  ViewToken,
  LayoutChangeEvent,
} from "react-native";
import { FlatList } from "react-native-gesture-handler";
import { Ionicons } from "@expo/vector-icons";
import { COLORS } from "../../constants";

import LazyImage from "../LazyImage";
import { commonStyles } from "../../../styles";
import { useImageAspectRatio } from "../../hooks/useImageAspectRatio";
import { SafePressable } from "@/design-system";

const { width: SCREEN_WIDTH } = Dimensions.get("window");

export interface ImageGalleryProps {
  images: string[];
  /**
   * Relación de aspecto usada mientras se mide la primera imagen, o si no se
   * puede medir. La galería adopta el ratio real de la imagen en cuanto lo
   * conoce, salvo que se fije `fixedAspectRatio`.
   */
  aspectRatio?: number; // 1 = cuadrado, 4/3 = horizontal, etc.
  /** Fuerza `aspectRatio` e ignora las dimensiones reales de la imagen. */
  fixedAspectRatio?: boolean;
  /**
   * Altura mínima del área de la galería, en píxeles.
   *
   * Existe para las tarjetas que flotan acciones (like/comentario/compartir)
   * encima de la foto: si el ratio real es muy apaisado, el contenedor queda
   * más bajo que la pila de botones y los que sobran caen sobre el fondo
   * blanco, donde al ser blancos se vuelven invisibles.
   *
   * NO altera el cálculo de aspect ratio: Yoga resuelve primero la altura vía
   * `aspectRatio` y después aplica esta restricción, así que solo sube la
   * altura cuando ya era insuficiente. Las verticales y cuadradas, que miden
   * bastante más, no se alteran.
   *
   * Las imágenes usan `height: "100%"` + `resizeMode="cover"`, de modo que una
   * galería más alta no deforma la foto: solo la recorta un poco más a los
   * lados, igual que hace Instagram con las panorámicas.
   *
   * Si se omite, el comportamiento es exactamente el actual.
   */
  minHeight?: number;
  showDots?: boolean;
  showImageCount?: boolean;
  onImagePress?: () => void;
  /** Notifica el índice de la imagen visible (para badges "1/N" externos). */
  onIndexChange?: (index: number) => void;
  /** Índice inicial para posicionar el carousel al montarse. */
  initialIndex?: number;
  /** Identidad del elemento que contiene la galería; cambia al reciclar una tarjeta. */
  resetKey?: string | number;
}

const ImageGallery: React.FC<ImageGalleryProps> = ({
  images,
  aspectRatio = 1,
  fixedAspectRatio = false,
  minHeight,
  showDots = true,
  showImageCount = false,
  onImagePress,
  onIndexChange,
  initialIndex = 0,
  resetKey,
}) => {
  const [containerWidth, setContainerWidth] = useState(SCREEN_WIDTH);
  const [currentIndex, setCurrentIndex] = useState(initialIndex);

  // La primera imagen marca la forma de la galería; el resto se ajusta dentro
  // sin recortarse (`contain`), como en Instagram.
  const measuredRatio = useImageAspectRatio(images?.[0], aspectRatio);
  const galleryAspectRatio = fixedAspectRatio ? aspectRatio : measuredRatio;

  // Referencia al FlatList - Tipado correcto para GH FlatList
  const flatListRef = useRef<FlatList<string>>(null);
  const previousResetKeyRef = useRef(resetKey);

  // Callback para manejar cambios de layout y ajustar el ancho de las imágenes
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const { width } = event.nativeEvent.layout;
      if (width > 0 && Math.abs(width - containerWidth) > 1) {
        setContainerWidth(width);
      }
    },
    [containerWidth],
  );

  // Se lee vía ref: onViewableItemsChanged debe tener identidad estable
  // (FlatList no admite cambiarlo), pero el callback puede variar entre renders.
  const onIndexChangeRef = useRef(onIndexChange);
  onIndexChangeRef.current = onIndexChange;

  // FlashList puede reciclar la tarjeta que contiene esta galería para otra
  // publicación. Reinicia el índice visual y el offset nativo al cambiar su ID.
  useEffect(() => {
    if (Object.is(previousResetKeyRef.current, resetKey)) return;

    previousResetKeyRef.current = resetKey;
    const nextIndex = Math.max(0, Math.min(initialIndex, images.length - 1));

    setCurrentIndex(nextIndex);
    onIndexChangeRef.current?.(nextIndex);
    flatListRef.current?.scrollToOffset({
      offset: containerWidth * nextIndex,
      animated: false,
    });
  }, [containerWidth, images.length, initialIndex, resetKey]);

  // Scroll inicial al índice proporcionado (para sincronizar con feed)
  useEffect(() => {
    if (initialIndex > 0 && flatListRef.current && containerWidth > 0) {
      flatListRef.current.scrollToIndex({
        index: initialIndex,
        animated: false,
      });
    }
  }, [initialIndex, containerWidth]);

  // Manejo optimizado del índice actual usando viewabilityConfig
  const onViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: ViewToken[] }) => {
      if (viewableItems.length > 0 && viewableItems[0].index !== null) {
        const idx = viewableItems[0].index;
        setCurrentIndex(idx);
        onIndexChangeRef.current?.(idx);
      }
    },
  ).current;

  const viewabilityConfig = useRef({
    itemVisiblePercentThreshold: 50,
  }).current;

  // Renderizado de cada item de la galería
  const renderItem = useCallback(
    ({ item }: { item: string }) => (
      <SafePressable
        activeOpacity={1}
        onPress={onImagePress}
        style={{ width: containerWidth }}
        // delayPressIn permite que el gesto de scroll se inicie sin que el componente
        // intercepte el toque inmediatamente como un tap.
        delayPressIn={80}
      >
        <LazyImage
          source={{ uri: item }}
          style={[styles.image, { width: containerWidth }]}
          resizeMode="cover"
        />
      </SafePressable>
    ),
    [containerWidth, onImagePress],
  );

  const keyExtractor = useCallback(
    (item: string, index: number) => `${index}-${item}`,
    [],
  );

  if (!images || images.length === 0) {
    return null;
  }

  return (
    <View
      style={[
        styles.container,
        { width: "100%", aspectRatio: galleryAspectRatio },
        // Restricción posterior al aspect ratio: solo actúa si la altura
        // resuelta fue menor que el mínimo (fotos muy apaisadas).
        minHeight ? { minHeight } : null,
      ]}
      onLayout={onLayout}
    >
      <FlatList
        ref={flatListRef}
        data={images}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        horizontal
        snapToInterval={containerWidth}
        decelerationRate="fast"
        disableIntervalMomentum={true}
        bounces={false}
        showsHorizontalScrollIndicator={false}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={viewabilityConfig}
        scrollEventThrottle={16}
        initialNumToRender={2}
        maxToRenderPerBatch={3}
        windowSize={5}
        removeClippedSubviews={false}
        nestedScrollEnabled={true}
        style={styles.scroll}
        initialScrollIndex={initialIndex}
        getItemLayout={(_, index) => ({
          length: containerWidth,
          offset: containerWidth * index,
          index,
        })}
        onScrollToIndexFailed={({ index }) => {
          setTimeout(() => {
            flatListRef.current?.scrollToIndex({
              index,
              animated: false,
            });
          }, 100);
        }}
      />

      {/* Indicadores de carousel (Dots) */}
      {showDots && images.length > 1 && (
        <View style={commonStyles.carouselDots}>
          {images.map((_, index) => (
            <View
              key={index}
              style={[
                commonStyles.dot,
                currentIndex === index && commonStyles.dotActive,
              ]}
            />
          ))}
        </View>
      )}

      {/* Badge de cantidad de imágenes (opcional) */}
      {showImageCount && images.length > 1 && (
        <View style={styles.imageCountBadge}>
          <Ionicons name="grid" size={10} color={COLORS.white} />
          <Text style={styles.imageCountText}>+{images.length - 1}</Text>
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    position: "relative",
    // Fondo oscuro: es lo que se ve como marco lateral (letterbox) en fotos
    // verticales que no llenan el ancho. En blanco, los iconos blancos de
    // like/comentario superpuestos se perderían.
    backgroundColor: COLORS.backgroundDeep,
    overflow: "hidden",
  },
  scroll: {
    width: "100%",
    height: "100%",
  },
  image: {
    height: "100%",
  },
  imageCountBadge: {
    position: "absolute",
    top: 12,
    right: 12,
    backgroundColor: COLORS.blackTransparent50,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 12,
    gap: 4,
  },
  imageCountText: {
    color: COLORS.white,
    fontSize: 10,
    fontWeight: "bold",
  },
});

export default React.memo(ImageGallery);
