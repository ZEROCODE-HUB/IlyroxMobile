import { useState, useEffect, useRef } from "react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/context/AuthContext";
import { FunctionsFetchError, FunctionsHttpError, RealtimeChannel } from "@supabase/supabase-js";
import { useModal } from "@/context/ModalContext";
import { logger } from "@/utils/logger";

const log = logger.scoped("useEasyBroker");

const SESSION_EXPIRED_MESSAGE = "Tu sesión de Ilyrox caducó. Inicia sesión de nuevo para conectar EasyBroker.";
const CONNECTION_MESSAGE = "No pudimos comunicarnos con EasyBroker. Revisa tu conexión y vuelve a intentarlo.";
const TEMPORARY_MESSAGE = "EasyBroker tiene un problema temporal. Intenta conectar de nuevo en unos minutos.";
const SAVE_FAILED_MESSAGE = "EasyBroker aceptó la clave, pero Ilyrox no pudo guardar la conexión. Vuelve a intentarlo.";
const SYNC_START_FAILED_MESSAGE = "Tu conexión con EasyBroker quedó guardada. Vuelve a pulsar Sincronizar para iniciar la importación.";
const VALIDATION_FAILED_MESSAGE = "No pudimos verificar tu conexión con EasyBroker. Vuelve a intentarlo.";

const PROVIDER_MESSAGES: Record<number, string> = {
    401: "EasyBroker no aceptó la clave. Copia la clave vigente desde Configuración → API para programadores y vuelve a intentarlo.",
    403: "Tu cuenta de EasyBroker no tiene permiso para consultar propiedades. Verifica el acceso con el administrador de tu cuenta.",
    429: "EasyBroker recibió demasiadas solicitudes. Espera un momento y vuelve a intentarlo.",
};

interface EasyBrokerFunctionResult {
    success?: boolean;
    code?: string;
    error?: string;
    provider_status?: number;
}

async function getFunctionErrorMessage(
    stage: "validation" | "sync",
    error: unknown,
    result?: EasyBrokerFunctionResult | null,
) {
    let httpStatus: number | undefined;
    if (error instanceof FunctionsHttpError) {
        const response: Response = error.context;
        httpStatus = response.status;
        result = await response.json().catch(() => null);
    }

    const providerStatus = result?.provider_status;
    log.warn("Falló la conexión o sincronización con EasyBroker", { stage, httpStatus, providerStatus });

    if (result?.code === "EASYBROKER_HTTP_ERROR" && typeof providerStatus === "number") {
        return PROVIDER_MESSAGES[providerStatus] ?? (providerStatus >= 500 ? TEMPORARY_MESSAGE : VALIDATION_FAILED_MESSAGE);
    }
    if (result?.code === "EASYBROKER_UNREACHABLE") return CONNECTION_MESSAGE;
    // Las versiones anteriores de la función devolvían 401 para cualquier fallo del proveedor.
    if (stage === "validation" && result?.error === "API Key inválida o sin permisos") {
        return VALIDATION_FAILED_MESSAGE;
    }
    if (httpStatus === 401) return SESSION_EXPIRED_MESSAGE;
    if (stage === "validation") {
        return error instanceof FunctionsFetchError || httpStatus === 504
            ? CONNECTION_MESSAGE
            : VALIDATION_FAILED_MESSAGE;
    }
    if (result?.code === "EASYBROKER_SYNC_START_FAILED") return SYNC_START_FAILED_MESSAGE;
    if (result?.code === "EASYBROKER_SYNC_FAILED") {
        return "La importación se inició, pero no pudo completarse. Revisa el historial antes de volver a sincronizar.";
    }
    return "No pudimos confirmar el resultado de la sincronización. Revisa el historial antes de volver a sincronizar.";
}

export interface SyncHistory {
    id: string;
    fecha: string;
    propiedades_procesadas: number;
    propiedades_nuevas: number;
    propiedades_actualizadas: number;
    propiedades_sin_cambios: number;
    errores: number;
    errores_detalle: { propiedad_id: string; error: string }[] | null;
    mensaje_error: string | null;
    status: string;
}

export interface Stats {
    total: number;
    lastSync: string | null;
}

export interface SyncProgress {
    procesadas: number;
    total: number;
}

export const useEasyBroker = () => {
    const { user } = useAuth();
    const { showModal } = useModal();

    // Estados
    const [apiKey, setApiKey] = useState("");
    const [hasApiKey, setHasApiKey] = useState(false);
    const [loading, setLoading] = useState(true);
    const [syncing, setSyncing] = useState(false);
    const [syncProgress, setSyncProgress] = useState<SyncProgress | null>(null);
    const [stats, setStats] = useState<Stats>({
        total: 0,
        lastSync: null,
    });
    const [history, setHistory] = useState<SyncHistory[]>([]);

    // Refs para control de suscripciones
    const channelRef = useRef<RealtimeChannel | null>(null);
    const isMountedRef = useRef(true);

    /**
     * Cargar datos iniciales
     */
    const loadInitialData = async () => {
        try {
            if (!isMountedRef.current) return;
            setLoading(true);

            // Cargar config
            const { data: config } = await supabase.rpc("obtener_config_easybroker");

            if (config?.success) {
                setHasApiKey(config.tiene_api_key);

                if (config.data) {
                    setStats({
                        total: config.data.total_propiedades_sincronizadas || 0,
                        lastSync: config.data.ultima_sincronizacion,
                    });

                    if (config.data.sincronizacion_en_progreso) {
                        // Verificar si la sync lleva más de 15 minutos (registro huérfano)
                        const { data: syncHuerfano } = await supabase
                            .from("sincronizaciones_easybroker")
                            .select("id, started_at")
                            .eq("usuario_id", user?.id)
                            .eq("status", "en_progreso")
                            .order("started_at", { ascending: false })
                            .limit(1)
                            .maybeSingle();

                        const QUINCE_MINUTOS = 15 * 60 * 1000;
                        const esHuerfano = syncHuerfano &&
                            (Date.now() - new Date(syncHuerfano.started_at).getTime()) > QUINCE_MINUTOS;

                        if (esHuerfano) {
                            // Limpiar estado colgado
                            await supabase
                                .from("sincronizaciones_easybroker")
                                .update({ status: "error", mensaje_error: "Tiempo de espera agotado", completed_at: new Date().toISOString() })
                                .eq("id", syncHuerfano.id);
                            await supabase
                                .from("easybroker_config")
                                .update({ sincronizacion_en_progreso: false })
                                .eq("usuario_id", user?.id);
                        } else {
                            setSyncing(true);
                        }
                    }
                }
            }

            // Cargar historial
            const { data: historial } = await supabase.rpc(
                "obtener_historial_sincronizaciones",
                { p_limit: 5 }
            );

            if (historial?.success && historial.data) {
                const filtered = historial.data.filter(
                    (item: SyncHistory) =>
                        item.status === "completada" || item.status === "error"
                );
                setHistory(filtered);
            }
        } catch (error) {
            log.error("Error loading data:", error);
        } finally {
            if (isMountedRef.current) {
                setLoading(false);
            }
        }
    };

    /**
     * Limpiar canal Realtime
     */
    const cleanupChannel = async () => {
        if (channelRef.current) {
            try {
                await supabase.removeChannel(channelRef.current);
            } catch (err) {
                log.warn("⚠️ Error removing sync channel:", err);
            }
            channelRef.current = null;
        }
    };

    /**
     * Configurar suscripción Realtime solo cuando está sincronizando
     */
    const setupSyncSubscription = async () => {
        if (!user?.id) return;

        // Limpiar suscripción anterior si existe
        await cleanupChannel();

        const channel = supabase
            .channel(`sync-updates-${user.id}`)
            .on(
                "postgres_changes",
                {
                    event: "UPDATE",
                    schema: "public",
                    table: "sincronizaciones_easybroker",
                    filter: `usuario_id=eq.${user.id}`,
                },
                (payload) => {
                    if (!isMountedRef.current) return;

                    const sync = payload.new;

                    if (sync.status === "en_progreso") {
                        // Actualizar progreso en tiempo real
                        if (sync.propiedades_procesadas != null && sync.total_publicadas != null) {
                            setSyncProgress({
                                procesadas: sync.propiedades_procesadas,
                                total: sync.total_publicadas,
                            });
                        }
                    } else if (sync.status === "completada") {
                        setSyncing(false);
                        setSyncProgress(null);
                        loadInitialData();

                        const sinCambios = sync.propiedades_sin_cambios ?? 0;
                        const hayNovedades = sync.propiedades_nuevas > 0 || sync.propiedades_actualizadas > 0;

                        let mensaje = "";
                        if (!hayNovedades) {
                            const detalle = sinCambios > 0 ? ` ${sinCambios} ya estaban al día.` : "";
                            mensaje = `No hay cambios. Tus propiedades ya están sincronizadas.${detalle}`;
                        } else {
                            const partes: string[] = [];
                            if (sync.propiedades_nuevas > 0) partes.push(`${sync.propiedades_nuevas} nuevas`);
                            if (sync.propiedades_actualizadas > 0) partes.push(`${sync.propiedades_actualizadas} actualizadas`);
                            if (sinCambios > 0) partes.push(`${sinCambios} sin cambios`);
                            if (sync.errores > 0) partes.push(`${sync.errores} con error`);
                            mensaje = partes.join(", ");
                        }

                        showModal({
                            title: hayNovedades ? "Sincronización completada" : "Todo al día",
                            message: mensaje,
                            confirmText: "OK",
                        });

                    } else if (sync.status === "error") {
                        setSyncing(false);
                        setSyncProgress(null);
                        loadInitialData();

                        const errorMsg =
                            sync.mensaje_error || "Hubo un problema en la sincronización";
                        showModal({ title: "Error en sincronización", message: errorMsg, confirmText: "OK" });
                    }
                }
            )
            .subscribe((status, err) => {
                if (err) {
                    log.error("EasyBroker Realtime subscription error:", err);
                }
                if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
                    log.warn("EasyBroker Realtime channel error, sync may not update in real-time");
                }
            });

        channelRef.current = channel;
    };

    /**
     * Effect: Cargar datos iniciales
     */
    useEffect(() => {
        isMountedRef.current = true;
        loadInitialData();

        return () => {
            isMountedRef.current = false;
            cleanupChannel();
        };
    }, []);

    /**
     * Effect: Configurar/limpiar suscripción según estado de sincronización
     */
    useEffect(() => {
        if (syncing && user?.id) {
            setupSyncSubscription();
        } else {
            cleanupChannel();
        }

        return () => {
            cleanupChannel();
        };
    }, [syncing, user?.id]);

    /**
     * Guardar API Key y sincronizar
     */
    const handleSaveAndSync = async () => {
        const key = apiKey.trim();
        if (!key) {
            showModal({ title: "Oops", message: "Ingresa tu API Key de EasyBroker", confirmText: "OK" });
            return;
        }
        if (!user?.id) {
            showModal({ title: "Sesión caducada", message: SESSION_EXPIRED_MESSAGE, confirmText: "OK" });
            return;
        }

        let saving = false;
        try {
            setLoading(true);

            // Validar API key antes de guardar
            const { data: testResult, error: testError } = await supabase.functions.invoke<EasyBrokerFunctionResult>(
                "sincronizar-easybroker",
                { body: { usuario_id: user.id, api_key: key, test_only: true }, timeout: 15000 },
            );

            if (testError || !testResult?.success) {
                showModal({
                    title: "No se pudo conectar con EasyBroker",
                    message: await getFunctionErrorMessage("validation", testError, testResult),
                    confirmText: "Entendido",
                });
                return;
            }

            saving = true;
            const { data, error, status } = await supabase.rpc("guardar_api_key_easybroker", {
                p_api_key: key,
            });

            if (error || !data?.success) {
                log.warn("No se pudo guardar la conexión con EasyBroker", { stage: "save", status, code: error?.code });
                const sessionExpired = status === 401 || data?.message === "Usuario no autenticado";
                showModal({
                    title: "No se pudo guardar la conexión",
                    message: sessionExpired ? SESSION_EXPIRED_MESSAGE : SAVE_FAILED_MESSAGE,
                    confirmText: "OK",
                });
                return;
            }

            setHasApiKey(true);
            setApiKey("");
            void handleSync();
        } catch (error) {
            if (saving) log.warn("No se pudo guardar la conexión con EasyBroker", { stage: "save" });
            showModal({
                title: "No se pudo conectar con EasyBroker",
                message: saving ? SAVE_FAILED_MESSAGE : await getFunctionErrorMessage("validation", error),
                confirmText: "OK",
            });
        } finally {
            if (isMountedRef.current) {
                setLoading(false);
            }
        }
    };

    /**
     * Iniciar sincronización manual
     */
    const handleSync = async () => {
        if (syncing) return;
        if (!user?.id) {
            showModal({ title: "Sesión caducada", message: SESSION_EXPIRED_MESSAGE, confirmText: "OK" });
            return;
        }

        let failureMessage: string;
        try {
            setSyncing(true);
            setSyncProgress(null);

            const { data, error } = await supabase.functions.invoke<EasyBrokerFunctionResult>(
                "sincronizar-easybroker",
                {
                    body: { usuario_id: user.id },
                }
            );

            if (!error && data?.success) {
                // La suscripción Realtime manejará las actualizaciones.
                return;
            }

            failureMessage = await getFunctionErrorMessage("sync", error, data);
        } catch (error) {
            failureMessage = await getFunctionErrorMessage("sync", error);
        }

        setSyncing(false);
        setSyncProgress(null);
        showModal({ title: "Error de sincronización", message: failureMessage, confirmText: "OK" });
    };

    const changeApiKey = () => {
        setHasApiKey(false);
    };

    return {
        apiKey,
        setApiKey,
        hasApiKey,
        loading,
        syncing,
        syncProgress,
        stats,
        history,
        handleSaveAndSync,
        handleSync,
        changeApiKey,
    };
};
