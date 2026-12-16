import React, { useState } from "react";
import {
  View,
  Text,
  Modal,
  StyleSheet,
  TouchableOpacity,
  FlatList,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import PropertyCard from "./cards/PropertyCard";
import { AppHeader } from "./AppHeader";
import { COLORS } from "../constants";
import { busquedas_guardadas, FeedItem, User } from "../types";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CommentsBottomSheet } from "./modals";
import { ConfirmationModal } from "./modals/ConfirmationModal";
import { closeThenNavigate } from "@/utils/closeThenNavigate";

/** Tiempo relativo: "hace un momento" / "hace N min" / "hace N h" / "hace N días". */
const formatRelative = (dateStr?: string): string => {
  if (!dateStr) return "";
  const then = new Date(dateStr).getTime();
  if (isNaN(then)) return "";
  const min = Math.floor((Date.now() - then) / 60000);
  if (min < 1) return "hace un momento";
  if (min < 60) return `hace ${min} min`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `hace ${hours} h`;
  const days = Math.floor(hours / 24);
  return `hace ${days} ${days === 1 ? "día" : "días"}`;
};

interface LeadPropertiesModalProps {
  visible: boolean;
  onClose: () => void;
  leadName: string;
  leadPhone: string;
  leadEmail: string;
  busquedaId: string;
  coincidences: FeedItem[];
  similars: FeedItem[];
  searchCriteria: {
    tipo_propiedad?: string;
    subtipo?: string;
    ciudad?: string;
    municipio?: string;
    colonia?: string;
    tipo_operacion?: string;
    precio_min?: number;
    precio_max?: number;
    moneda?: string;
    habitaciones?: string;
    banos?: string;
    estacionamientos?: string;
    metros_terreno?: number;
    metros_construccion?: number;
    estado?: string;
    zona?: string;
    genero?: string;
    codigo_propiedad?: string;
  };
  /** Indica si la búsqueda tiene polígonos dibujados */
  hasPolygon?: boolean;
  onPropertyClick: (propertyId: string) => void;
  onUserClick: (user: User) => void;
  onDeleteSearch: (busquedaId: string) => void;
  onSuspendSearch: (busquedaId: string, currentlyActive: boolean) => void;
  currentUserId?: string;
  /** Objeto completo de la búsqueda guardada (para pasar al flujo de edición) */
  busqueda?: busquedas_guardadas;
  /** Callback para abrir el flujo de edición de criterios */
  onEditSearch?: () => void;
}

export const LeadPropertiesModal: React.FC<LeadPropertiesModalProps> = ({
  visible,
  onClose,
  leadName,
  leadPhone,
  leadEmail,
  busquedaId,
  coincidences,
  similars,
  searchCriteria = {},
  onPropertyClick,
  onUserClick,
  onDeleteSearch,
  onSuspendSearch,
  currentUserId,
  busqueda,
  onEditSearch,
  hasPolygon = false,
}) => {
  const insets = useSafeAreaInsets();
  const safeStyle = {
    flex: 1,
    backgroundColor: COLORS.white,
    paddingBottom: Math.max(insets.bottom, 10),
    paddingLeft: insets.left,
    paddingRight: insets.right,
  };
  const [activeTab, setActiveTab] = useState<"coincidencia" | "similar">(
    "coincidencia",
  );
  const [selectedFeedItemId, setSelectedFeedItemId] = useState<string | null>(
    null,
  );
  const [showCommentsModal, setShowCommentsModal] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showSuspendConfirm, setShowSuspendConfirm] = useState(false);

  const isSearchActive = busqueda?.activa ?? true;

  const handleConfirmSuspend = () => {
    setShowSuspendConfirm(false);
    onSuspendSearch(busquedaId, isSearchActive);
  };

  // El ConfirmationModal global de ModalContext se renderiza en la raíz de la
  // app y queda invisible detrás de este <Modal> nativo (bug modal-dentro-de-
  // modal en iOS). Usamos un ConfirmationModal LOCAL, hijo de este modal, que sí
  // se presenta encima. Ver reference_ilyrox_modal_dentro_de_modal.
  const handleConfirmDelete = () => {
    setShowDeleteConfirm(false);
    onDeleteSearch(busquedaId);
    onClose();
  };

  const handleCommentClick = (feedItemId: string) => {
    setSelectedFeedItemId(feedItemId);
    setShowCommentsModal(true);
  };

  const activeList = activeTab === "coincidencia" ? coincidences : similars;
  const badgeColor = activeTab === "coincidencia" ? COLORS.primaryDark : "#8E8E93";
  const badgeText = activeTab === "coincidencia" ? "Match" : "Similar";

  const formatCompactPrice = (amount: number, currency: string = "MXN") => {
    const symbol = currency === "USD" ? "US$" : "$";
    if (!amount) return `${symbol}0`;
    if (amount >= 1000000) {
      return `${symbol}${(amount / 1000000).toFixed(1).replace(/\.0$/, "")}M`;
    }
    if (amount >= 1000) {
      return `${symbol}${(amount / 1000).toFixed(0)}k`;
    }
    return `${symbol}${amount}`;
  };

  const renderSearchDetail = (
    icon: keyof typeof Ionicons.glyphMap,
    value?: string | number,
  ) => {
    // Show if value exists (including 0 for number strings if they are formatted as such)
    if (value === undefined || value === null || value === "") return null;

    return (
      <View style={styles.detailItem}>
        <Ionicons name={icon} size={14} color={COLORS.textSecondary} />
        <Text style={styles.detailText}>{String(value)}</Text>
      </View>
    );
  };

  // Componente scrolleable que contiene search info + tabs (va como ListHeaderComponent del FlatList)
  const ListHeader = (
    <>
      {/* Search Info Section */}
      <View style={styles.searchInfoSection}>
        <Text style={styles.detailText}>
          <Text style={styles.detailLabel}>Busca casa: </Text>
          {formatCompactPrice(searchCriteria.precio_min || 0, searchCriteria.moneda)} -{" "}
          {formatCompactPrice(searchCriteria.precio_max || 0, searchCriteria.moneda)}
        </Text>
        <Text style={styles.sectionTitle}>
          <Ionicons
            name="call-outline"
            size={16}
            color={COLORS.textSecondary}
          />{" "}
          {leadPhone}
        </Text>
        {leadEmail && (
          <Text style={styles.emailText}>
            <Ionicons
              name="mail-outline"
              size={16}
              color={COLORS.textSecondary}
            />{" "}
            {leadEmail}
          </Text>
        )}
        {!isSearchActive && (
          <View style={styles.suspendedBadge}>
            <Ionicons
              name="pause-circle"
              size={16}
              color={COLORS.warning}
            />
            <Text style={styles.suspendedText}>Búsqueda suspendida</Text>
          </View>
        )}
        <View style={styles.criteriaContainer}>
          {renderSearchDetail(
            "home-outline",
            searchCriteria.tipo_propiedad,
          )}
          {renderSearchDetail("business-outline", searchCriteria.subtipo)}
          {renderSearchDetail(
            "pricetag-outline",
            searchCriteria.tipo_operacion,
          )}
          {renderSearchDetail(
            "location-outline",
            searchCriteria.municipio || searchCriteria.ciudad,
          )}
          {(searchCriteria.zona || searchCriteria.colonia) && renderSearchDetail(
            "map-outline",
            searchCriteria.zona || searchCriteria.colonia,
          )}
          {hasPolygon && renderSearchDetail(
            "layers-outline",
            "Zona dibujada",
          )}
          {renderSearchDetail("globe-outline", searchCriteria.estado)}
        </View>
        <View style={styles.criteriaContainer2}>
          {renderSearchDetail("bed-outline", searchCriteria.habitaciones)}
          {renderSearchDetail("water-outline", searchCriteria.banos)}
          {renderSearchDetail(
            "car-outline",
            searchCriteria.estacionamientos,
          )}
          {renderSearchDetail(
            "construct-outline",
            searchCriteria.metros_construccion === null
              ? ""
              : `${searchCriteria.metros_construccion} m²`,
          )}
          {renderSearchDetail(
            "grid-outline",
            searchCriteria.metros_terreno === null
              ? ""
              : `${searchCriteria.metros_terreno} m²`,
          )}
        </View>
      </View>

      {/* Tabs */}
      <View style={styles.tabContainer}>
        <TouchableOpacity
          style={[
            styles.tab,
            activeTab === "coincidencia" && styles.activeTab,
          ]}
          onPress={() => setActiveTab("coincidencia")}
        >
          <Text
            style={[
              styles.tabText,
              activeTab === "coincidencia" && styles.activeTabText,
            ]}
            numberOfLines={1}
          >
            Coincidencias ({coincidences.length})
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[
            styles.tab,
            activeTab === "similar" && styles.activeTabSimilar,
          ]}
          onPress={() => setActiveTab("similar")}
        >
          <Text
            style={[
              styles.tabText,
              activeTab === "similar" && styles.activeTabText,
            ]}
            numberOfLines={1}
          >
            Similares ({similars.length})
          </Text>
        </TouchableOpacity>
      </View>
    </>
  );

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={safeStyle}>
        <View style={styles.container}>
          {/* Fixed Header - only AppHeader is sticky */}
          <View style={styles.fixedHeader}>
            <AppHeader
              title={leadName}
              showBackButton
              onBack={onClose}
              rightComponent={
                <View style={styles.headerActions}>
                  <TouchableOpacity
                    onPress={() => setShowSuspendConfirm(true)}
                    hitSlop={{ top: 12, bottom: 12, left: 10, right: 10 }}
                    style={styles.headerBtn}
                  >
                    <Ionicons
                      name={isSearchActive ? "pause-circle-outline" : "play-circle-outline"}
                      size={24}
                      color={isSearchActive ? COLORS.warning : COLORS.success}
                    />
                  </TouchableOpacity>
                  {onEditSearch && (
                    <TouchableOpacity
                      onPress={onEditSearch}
                      hitSlop={{ top: 12, bottom: 12, left: 10, right: 10 }}
                      style={styles.headerBtn}
                    >
                      <Ionicons
                        name="create-outline"
                        size={22}
                        color={COLORS.textSecondary}
                      />
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    onPress={() => setShowDeleteConfirm(true)}
                    hitSlop={{ top: 12, bottom: 12, left: 10, right: 10 }}
                    style={styles.headerBtn}
                  >
                    <Ionicons
                      name="trash-outline"
                      size={22}
                      color={COLORS.error}
                    />
                  </TouchableOpacity>
                </View>
              }
            />
          </View>

          {/* Properties List — FlatList VIRTUALIZADO.
              Antes era un ScrollView con activeList.map(): instanciaba TODAS las
              tarjetas (con sus imágenes) de una sola vez. Con muchos matches
              (p.ej. 184) eso congelaba la UI ~15s en Android y más en iPhone.
              El FlatList solo monta las visibles (+ un margen), así que abre al
              instante sin importar el total. */}
          <FlatList
            ListHeaderComponent={ListHeader}
            data={activeList}
            style={styles.scrollView}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
            keyExtractor={(item, index) => item.id || String(index)}
            initialNumToRender={4}
            maxToRenderPerBatch={4}
            windowSize={7}
            removeClippedSubviews={false}
            renderItem={({ item: property }) => (
              <View style={styles.propertyCardWrapper}>
                <PropertyCard
                  onUserClick={(user) => onUserClick(user)}
                  item={property}
                  onClick={() =>
                    onPropertyClick(property.propertyDetails?.id || property.id)
                  }
                  onCommentClick={() => handleCommentClick(property.id)}
                  currentUserId={currentUserId}
                  // Cerrar este modal nativo antes de abrir la pantalla de
                  // mensajes; si no, en iOS se abre por detrás.
                  onBeforeNavigate={() =>
                    new Promise<void>((resolve) => {
                      // Cerrar este modal nativo antes de navegar (iOS: si se
                      // abre con el modal presentado queda por detrás).
                      closeThenNavigate(onClose, resolve);
                    })
                  }
                />
                {/* Badge Overlay */}
                <View
                  style={[styles.cardBadge, { backgroundColor: badgeColor }]}
                >
                  <Text style={styles.cardBadgeText}>{badgeText}</Text>
                </View>
                {/* Tiempo en que Ilyrox encontró el match */}
                {property.matchedAt ? (
                  <View style={styles.foundRow}>
                    <Ionicons
                      name="time-outline"
                      size={12}
                      color={COLORS.textTertiary}
                    />
                    <Text style={styles.foundText}>
                      Encontrado {formatRelative(property.matchedAt)}
                    </Text>
                  </View>
                ) : null}
              </View>
            )}
            ListEmptyComponent={
              <View style={styles.emptyState}>
                <Ionicons
                  name="search-outline"
                  size={48}
                  color={COLORS.textTertiary}
                />
                <Text style={styles.emptyText}>
                  No hay propiedades en esta sección
                </Text>
              </View>
            }
          />

          {/* Comments Modal */}
          {selectedFeedItemId && (
            <CommentsBottomSheet
              visible={showCommentsModal}
              onClose={() => {
                setShowCommentsModal(false);
                setSelectedFeedItemId(null);
              }}
              feedItemId={selectedFeedItemId}
              currentUserId={currentUserId}
            />
          )}

          {/* Confirmación de borrado — local, para que se presente encima del
              <Modal> nativo y no detrás (ver handleConfirmDelete). */}
          <ConfirmationModal
            visible={showDeleteConfirm}
            title="Eliminar búsqueda"
            message="¿Estás seguro de que deseas eliminar esta búsqueda guardada? Se eliminarán todos los matches asociados."
            confirmText="Eliminar"
            cancelText="Cancelar"
            confirmVariant="danger"
            onConfirm={handleConfirmDelete}
            onCancel={() => setShowDeleteConfirm(false)}
          />

          {/* Confirmación de suspensión/reactivación — local */}
          <ConfirmationModal
            visible={showSuspendConfirm}
            title={isSearchActive ? "Suspender búsqueda" : "Activar búsqueda"}
            message={
              isSearchActive
                ? "Puedes pausar esta búsqueda para dejar de recibir nuevos matches. Podrás activarla en cualquier momento."
                : "¿Deseas activar esta búsqueda para volver a recibir nuevos matches?"
            }
            confirmText={isSearchActive ? "Suspender" : "Activar"}
            cancelText="Cancelar"
            confirmVariant={isSearchActive ? "danger" : "primary"}
            onConfirm={handleConfirmSuspend}
            onCancel={() => setShowSuspendConfirm(false)}
          />
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  fixedHeader: {
    backgroundColor: COLORS.white,
    zIndex: 10,
    elevation: 4,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  headerBtn: {
    padding: 8,
  },
  searchInfoSection: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 4,
    backgroundColor: COLORS.white,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: "800",
    color: COLORS.textTertiary,
    textTransform: "uppercase",
    marginBottom: 10,
    letterSpacing: 1,
  },
  emailText: {
    fontSize: 13,
    color: COLORS.textTertiary,
    fontWeight: "600",
    paddingVertical: 4,
  },
  suspendedBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: COLORS.warningLight,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    alignSelf: "flex-start",
    marginTop: 8,
  },
  suspendedText: {
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.warning,
  },
  criteriaContainer: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  criteriaContainer2: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 2,
  },
  detailItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 10,
  },
  detailText: {
    fontSize: 13,
    color: COLORS.textPrimary,
    fontWeight: "600",
    paddingVertical: 4,
  },
  detailLabel: {
    color: COLORS.textSecondary,
    fontWeight: "400",
  },
  tabContainer: {
    flexDirection: "row",
    backgroundColor: COLORS.white,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.cardBorder,
  },
  tab: {
    paddingVertical: 10,
    paddingHorizontal: 18,
    marginRight: 10,
    borderRadius: 25,
    backgroundColor: COLORS.cardBorder,
  },
  activeTab: {
    backgroundColor: "#FF3B30",
  },
  activeTabSimilar: {
    backgroundColor: "#8E8E93",
  },
  tabText: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.textSecondary,
  },
  activeTabText: {
    color: COLORS.white,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    // paddingHorizontal 0: las secciones del ListHeader (info + tabs) y las
    // tarjetas traen su propio margen horizontal de 16.
    paddingTop: 0,
    paddingBottom: 100,
  },
  propertyCardWrapper: {
    backgroundColor: COLORS.white,
    borderRadius: 16,
    marginHorizontal: 16,
    marginBottom: 24,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: COLORS.cardBorder,
    position: "relative",
    paddingTop: 45,
    // Add shadow for better separation
    elevation: 2,
    shadowColor: COLORS.black,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 5,
  },
  cardBadge: {
    position: "absolute",
    top: 14,
    left: 14,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 12,
    zIndex: 10,
    elevation: 4,
    shadowColor: COLORS.black,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 3,
  },
  cardBadgeText: {
    color: "white",
    fontSize: 11,
    fontWeight: "900",
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  foundRow: {
    position: "absolute",
    top: 16,
    right: 14,
    zIndex: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  foundText: {
    fontSize: 11,
    fontWeight: "500",
    color: COLORS.textTertiary,
  },
  emptyState: {
    alignItems: "center",
    marginTop: 60,
    paddingHorizontal: 32,
    gap: 12,
  },
  emptyText: {
    color: COLORS.textTertiary,
    fontSize: 15,
    fontWeight: "500",
  },
});
