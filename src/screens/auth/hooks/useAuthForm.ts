/**
 * useAuthForm.ts
 * Hook para manejar el estado y validación de formularios de autenticación
 */

import { useState, useCallback, useEffect, useRef } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useAuth } from "@/context/AuthContext";
import { Platform } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { supabase } from "@/lib/supabase";
import { collapseSpaces } from "@/utils/stringNormalizer";
import { logger } from "@/utils/logger";

import { OneSignal } from "react-native-onesignal";
import { useImageUpload } from "@/hooks";
import { applyStoredAdvisorInvite } from "@/services/communityService";
import * as Burnt from "burnt";
import { isMediaUnavailable, MEDIA_UNAVAILABLE_MESSAGE } from "@/services/uploadService";

const log = logger.scoped("auth-form");

export interface AuthFormState {
  // Credenciales
  email: string;
  password: string;
  confirmPassword: string;
  // Datos personales
  name: string;
  lastNamePaterno: string;
  lastNameMaterno: string;
  phone: string;
  pais: string;
  estado: string;
  avatarUri: string | null;
  // Datos profesionales
  ocupacion: string;
  modalidad: string;
  nombreInmobiliaria: string;
  fechaInicioCarrera: string;
  biografia: string;
  // Aceptaciones legales
  acceptedTerms: boolean;
  acceptedPrivacy: boolean;
  acceptedAge: boolean;
  acceptedMarketing: boolean;
}

const initialFormState: AuthFormState = {
  email: "",
  password: "",
  confirmPassword: "",
  name: "",
  lastNamePaterno: "",
  lastNameMaterno: "",
  phone: "+52",
  pais: "Mexico",
  estado: "",
  avatarUri: null,
  ocupacion: "",
  modalidad: "",
  nombreInmobiliaria: "",
  fechaInicioCarrera: "",
  biografia: "",
  acceptedTerms: false,
  acceptedPrivacy: false,
  acceptedAge: false,
  acceptedMarketing: false,
};

// REV13-07: borrador del registro. Si el usuario sale a la camara/galeria y el sistema cierra o reinicia la app, el
// formulario se recupera (SIN contrasenas: esas nunca se guardan). Caduca a la hora.
const DRAFT_KEY = "ilyrox:registro_borrador:v1";
// REV24: las contrasenas NO van al borrador normal; se guardan cifradas (Keystore/Keychain) solo mientras dura el registro,
// para poder volver al paso 2 si Android cierra la app al elegir la foto. Si el modulo no esta, se pide la contrasena de nuevo.
const PW_KEY = "ilyrox_registro_pw_v1";
async function guardarClaves(p: string, c: string) {
  try {
    const SS = require("expo-secure-store");
    if (p) await SS.setItemAsync(PW_KEY, JSON.stringify({ p, c, ts: Date.now() }));
    else await SS.deleteItemAsync(PW_KEY);
  } catch {
    /* sin modulo seguro: no se guarda */
  }
}
async function leerClaves(): Promise<{ p: string; c: string } | null> {
  try {
    const SS = require("expo-secure-store");
    const raw = await SS.getItemAsync(PW_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw);
    // Caduca a las 2 horas: pasado ese tiempo se borra y se pide la contrasena de nuevo.
    if (!d?.ts || Date.now() - d.ts > 2 * 60 * 60 * 1000) {
      await SS.deleteItemAsync(PW_KEY);
      return null;
    }
    return d;
  } catch {
    return null;
  }
}
async function borrarClaves() {
  try {
    const SS = require("expo-secure-store");
    await SS.deleteItemAsync(PW_KEY);
  } catch {
    /* nada */
  }
}
const DRAFT_MAX_AGE_MS = 60 * 60 * 1000;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// REV13-10: traza del inicio de sesion en debug_logs (SIN correo ni contrasena). Si la app se cierra al fallar un inicio
// de sesion, el ultimo evento guardado dice si cerro ANTES de la respuesta del servidor o DESPUES (al mostrar el error).
function trazaLogin(evento: string, extra?: Record<string, unknown>) {
  try {
    supabase
      .from("debug_logs")
      .insert({
        contexto: "login_trace",
        payload: { evento, plataforma: Platform.OS, version: String(Platform.Version), ts: new Date().toISOString(), ...(extra ?? {}) },
      })
      .then(
        () => {},
        () => {},
      );
  } catch {
    // diagnostico: nunca debe afectar al inicio de sesion
  }
}

const PASSWORD_RULES = [
  { test: (p: string) => p.length >= 8,          label: "mínimo 8 caracteres" },
  { test: (p: string) => /[A-Z]/.test(p),        label: "una mayúscula" },
  { test: (p: string) => /[a-z]/.test(p),        label: "una minúscula" },
  { test: (p: string) => /\d/.test(p),            label: "un número" },
  { test: (p: string) => /[!@#$%^&*()_+\-=\[\]{}|;':",.<>?/\\]/.test(p), label: "un carácter especial (!@#...)" },
];

function getPasswordError(password: string): string {
  const missing = PASSWORD_RULES.filter((r) => !r.test(password)).map((r) => r.label);
  return missing.length ? `Falta${missing.length > 1 ? "n" : ""}: ${missing.join(", ")}` : "";
}

export function getPasswordStrength(password: string): { label: string; met: boolean }[] {
  return PASSWORD_RULES.map((r) => ({ label: r.label, met: r.test(password) }));
}

export function useAuthForm() {
  const [formState, setFormState] = useState<AuthFormState>(initialFormState);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [step, setStep] = useState(1);
  const [mode, setMode] = useState<"login" | "register">("login");

  const { uploadImage } = useImageUpload();

  const { beginEmailRegistration, finishEmailRegistration } = useAuth();
  const pendingRegistration = useRef<{ email: string; userId: string } | null>(null);
  const registrationBusy = useRef(false);
  const registrationActive = useRef(false);

  // Los errores de auth se muestran como banner INLINE dentro del bottom sheet:
  // en iOS no se puede presentar el ConfirmationModal (Modal nativo) sobre el
  // AppBottomSheet (otro Modal nativo), así que no aparecería. Reutilizamos la
  // firma de showModal pero escribimos en este estado en vez de abrir el modal.
  const [error, setError] = useState<string | null>(null);
  const showModal = useCallback(
    (opts: { title?: string; message: string; confirmText?: string }) => {
      setError(opts.message);
    },
    [],
  );
  const clearError = useCallback(() => setError(null), []);

  // Actualizar campo individual
  const updateField = useCallback(
    <K extends keyof AuthFormState>(field: K, value: AuthFormState[K]) => {
      setFormState((prev) => ({ ...prev, [field]: value }));
      setError(null);
    },
    [],
  );

  // Validación inline por campo (llamar en onBlur)
  const validateField = useCallback(
    (field: keyof AuthFormState, value: string) => {
      let error = "";
      if (field === "email" && value && !EMAIL_REGEX.test(value))
        error = "Email inválido";
      if (field === "password" && value)
        error = getPasswordError(value);
      if (field === "confirmPassword" && value && value !== formState.password)
        error = "Las contraseñas no coinciden";
      if (field === "phone" && value) {
        const digits = value.replace(/\D/g, "");
        if (digits.length < 10) error = "Teléfono debe tener 10 dígitos";
      }
      setFieldErrors((prev) => ({ ...prev, [field]: error }));
    },
    [formState.password],
  );

  // Guardar borrador del registro (con debounce) mientras se llena el formulario.
  useEffect(() => {
    if (mode !== "register") return;
    const { password: _p, confirmPassword: _c, ...resto } = formState;
    const { password: _p0, confirmPassword: _c0, ...restoInicial } = initialFormState;
    if (JSON.stringify(resto) === JSON.stringify(restoInicial)) return;
    const t = setTimeout(() => {
      AsyncStorage.setItem(DRAFT_KEY, JSON.stringify({ form: resto, step, ts: Date.now() })).catch(() => {});
      guardarClaves(formState.password, formState.confirmPassword);
    }, 400);
    return () => clearTimeout(t);
  }, [formState, mode, step]);

  // Recuperar el borrador (si existe y no caduco). Devuelve true si habia uno.
  const restoreDraft = useCallback(async (): Promise<boolean> => {
    try {
      const raw = await AsyncStorage.getItem(DRAFT_KEY);
      if (!raw) return false;
      const d = JSON.parse(raw);
      if (!d?.form || !d?.ts || Date.now() - d.ts > DRAFT_MAX_AGE_MS) {
        await AsyncStorage.removeItem(DRAFT_KEY);
        await borrarClaves();
        return false;
      }
      let avatarUri = d.form?.avatarUri;
      // REV23: en Android, al abrir la galeria el sistema puede cerrar la app; la foto elegida queda "pendiente" y se recupera aqui.
      if (Platform.OS === "android") {
        try {
          const pend: any = await ImagePicker.getPendingResultAsync();
          const primero: any = Array.isArray(pend) ? pend[0] : pend;
          const asset = primero?.assets?.[0];
          if (asset?.uri) avatarUri = asset.uri;
        } catch {
          /* sin foto pendiente */
        }
      }
      // REV24: si habia contrasena guardada de forma segura y estabas en el paso 2, regresas al paso 2 tal cual.
      const claves = await leerClaves();
      if (claves?.p && d.step === 2) {
        setFormState({ ...initialFormState, ...d.form, avatarUri, password: claves.p, confirmPassword: claves.c || claves.p });
        setStep(2);
      } else {
        setFormState({ ...initialFormState, ...d.form, avatarUri, password: "", confirmPassword: "" });
        setStep(1);
        Burnt.toast({
          title: "Retomamos tu registro",
          message: "Tu foto y tus datos se guardaron. Solo vuelve a escribir tu contraseña.",
          preset: "none",
          duration: 5,
        });
      }
      setMode("register");
      return true;
    } catch {
      return false;
    }
  }, []);

  // Resetear formulario
  const resetForm = useCallback(() => {
    setFormState(initialFormState);
    setStep(1);
    setError(null);
  }, []);

  // Validación Paso 1 (datos básicos)
  const validateStep1 = useCallback((): boolean => {
    const {
      name,
      lastNamePaterno,
      lastNameMaterno,
      email,
      password,
      confirmPassword,
      estado,
    } = formState;

    if (
      !name ||
      !lastNamePaterno ||
      !lastNameMaterno ||
      !email ||
      !password ||
      !estado
    ) {
      showModal({
        title: "Error",
        message: "Por favor completa todos los campos obligatorios",
        confirmText: "OK",
      });
      return false;
    }
    if (!EMAIL_REGEX.test(email)) {
      showModal({
        title: "Error",
        message: "Email inválido",
        confirmText: "OK",
      });
      return false;
    }
    const pwdError = getPasswordError(password);
    if (pwdError) {
      showModal({
        title: "Contraseña insegura",
        message: pwdError,
        confirmText: "OK",
      });
      return false;
    }
    if (password !== confirmPassword) {
      showModal({
        title: "Error",
        message: "Las contraseñas no coinciden",
        confirmText: "OK",
      });
      return false;
    }
    return true;
  }, [formState]);

  // Validación datos profesionales
  const validateProfessionalData = useCallback(
    (requireEstado = false): boolean => {
      const {
        avatarUri,
        estado,
        ocupacion,
        modalidad,
        nombreInmobiliaria,
        fechaInicioCarrera,
        biografia,
        acceptedTerms,
        acceptedPrivacy,
        acceptedAge,
      } = formState;

      if (!avatarUri) {
        showModal({
          title: "Error",
          message: "Agrega una foto de perfil para continuar",
          confirmText: "OK",
        });
        return false;
      }
      if (requireEstado && !estado) {
        showModal({
          title: "Error",
          message: "Selecciona tu estado",
          confirmText: "OK",
        });
        return false;
      }
      if (!ocupacion) {
        showModal({
          title: "Error",
          message: "Selecciona tu ocupación",
          confirmText: "OK",
        });
        return false;
      }
      if (ocupacion === "Asesor Inmobiliario") {
        if (!modalidad) {
          showModal({
            title: "Error",
            message: "Selecciona tu modalidad",
            confirmText: "OK",
          });
          return false;
        }
        if (modalidad === "Inmobiliaria" && !nombreInmobiliaria) {
          showModal({
            title: "Error",
            message: "Ingresa el nombre de la inmobiliaria",
            confirmText: "OK",
          });
          return false;
        }
      }
      if (!fechaInicioCarrera) {
        showModal({
          title: "Error",
          message: "Selecciona la fecha en que iniciaste tu carrera",
          confirmText: "OK",
        });
        return false;
      }
      if (!biografia) {
        showModal({
          title: "Error",
          message: "Ingrese su biografía",
          confirmText: "OK",
        });
        return false;
      }
      // Validaciones legales obligatorias
      if (!acceptedTerms) {
        showModal({
          title: "Aceptación requerida",
          message: "Debes aceptar los Términos y Condiciones de ILYROX para continuar",
          confirmText: "OK",
        });
        return false;
      }
      if (!acceptedPrivacy) {
        showModal({
          title: "Aceptación requerida",
          message: "Debes confirmar que has leído la Política de Privacidad",
          confirmText: "OK",
        });
        return false;
      }
      if (!acceptedAge) {
        showModal({
          title: "Aceptación requerida",
          message: "Debes confirmar que tienes 18 años o más",
          confirmText: "OK",
        });
        return false;
      }
      return true;
    },
    [formState],
  );

  // Validación login
  const validateLogin = useCallback((): boolean => {
    const { email, password } = formState;
    if (!email || !password) {
      showModal({
        title: "Error",
        message: "Por favor ingresa email y contraseña",
        confirmText: "OK",
      });
      return false;
    }
    return true;
  }, [formState]);

  // Login con email
  const handleLogin = useCallback(async (): Promise<boolean> => {
    setError(null);
    if (!validateLogin()) return false;

    setLoading(true);
    try {
      trazaLogin("intento");
      // REV13-10: un espacio al final o una mayuscula del teclado hacian fallar un correo valido.
      const { data, error } = await supabase.auth.signInWithPassword({
        email: formState.email.trim().toLowerCase(),
        password: formState.password,
      });

      if (error) throw error;

      trazaLogin("respuesta_ok");
      if (data?.user) {
        OneSignal.login(data.user.id);
      }
      return true;
    } catch (error: any) {
      trazaLogin("respuesta_error", { status: error?.status ?? null, codigo: error?.code ?? null, mensaje: String(error?.message ?? "").slice(0, 120) });
      const sinRed = /network|fetch|timeout|offline/i.test(String(error?.message ?? "")) || error?.status === 0;
      showModal({
        title: "Error",
        message: sinRed
          ? "No se pudo conectar. Revisa tu conexión a internet e intenta de nuevo."
          : "Correo o contraseña incorrectos. Si aún no tienes cuenta, usa \"Crear cuenta\".",
        confirmText: "OK",
      });
      return false;
    } finally {
      setLoading(false);
    }
  }, [formState, validateLogin]);

  // Registro con email
  const handleRegister = useCallback(async (): Promise<boolean> => {
    if (registrationBusy.current) return false;
    setError(null);
    if (!validateStep1() || !validateProfessionalData()) return false;

    const email = formState.email.trim().toLowerCase();
    const pending = pendingRegistration.current;
    if (registrationActive.current && pending?.email !== email) {
      setError("Para terminar el registro, usa el correo con el que creaste la cuenta.");
      return false;
    }
    let registration = pending?.email === email ? pending : null;

    registrationBusy.current = true;
    setLoading(true);
    try {
      const celularDigits = formState.phone.replace(/\D/g, "").slice(2);
      if (celularDigits.length >= 10) {
        const phoneCheck = supabase
          .from("perfiles")
          .select("id")
          .eq("celular", celularDigits);
        if (registration) phoneCheck.neq("id", registration.userId);
        const { data: existingPhone } = await phoneCheck.limit(1).maybeSingle();

        if (existingPhone) {
          setError("Ya existe una cuenta registrada con este número de teléfono.");
          return false;
        }
      }

      const profileDetails = {
        nombre: collapseSpaces(formState.name),
        apellido_paterno: collapseSpaces(formState.lastNamePaterno),
        apellido_materno: collapseSpaces(formState.lastNameMaterno),
        nombre_completo: collapseSpaces(
          `${formState.name} ${formState.lastNamePaterno} ${formState.lastNameMaterno}`,
        ),
        estado: formState.estado,
        ocupacion: formState.ocupacion,
        modalidad: formState.modalidad || null,
        nombre_inmobiliaria: formState.nombreInmobiliaria || null,
        fecha_inicio_carrera: formState.fechaInicioCarrera || null,
        biografia: formState.biografia || null,
        prefijo_celular: "+52",
        celular: celularDigits.length >= 10 ? celularDigits : null,
      };

      // SIGNED_IN puede emitirse antes de que signUp devuelva la sesión.
      beginEmailRegistration(email);
      registrationActive.current = true;
      if (!registration) {
        const { data, error } = await supabase.auth.signUp({
          email,
          password: formState.password,
          options: {
            data: {
              ...profileDetails,
              pais: "Mexico",
              rol: "cliente",
              accepted_terms: formState.acceptedTerms,
              accepted_privacy: formState.acceptedPrivacy,
              accepted_age: formState.acceptedAge,
              accepted_marketing: formState.acceptedMarketing,
            },
          },
        });
        if (error) throw error;
        if (!data.session && data.user?.identities?.length === 0) {
          setError("Ya existe una cuenta registrada con este correo electrónico.");
          return false;
        }
        if (!data.user || data.user.email?.toLowerCase() !== email) {
          throw new Error("No se pudo identificar la cuenta creada.");
        }

        registration = { email, userId: data.user.id };
        pendingRegistration.current = registration;
        if (!data.session) {
          setError("Confirma tu correo y vuelve a pulsar Finalizar registro.");
          return false;
        }
      }

      const { userId } = registration;
      const { data: currentAuth, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;
      let session = currentAuth.session;
      if (!session) {
        const { data, error } = await supabase.auth.signInWithPassword({
          email,
          password: formState.password,
        });
        if (error?.code === "email_not_confirmed") {
          setError("Confirma tu correo y vuelve a pulsar Finalizar registro.");
          return false;
        }
        if (error) throw error;
        session = data.session;
      }
      if (session?.user.id !== userId) {
        throw new Error("La sesión no corresponde a la cuenta del registro.");
      }

      const { data: existingProfile, error: profileError } = await supabase
        .from("perfiles")
        .select("id")
        .eq("id", userId)
        .maybeSingle();
      if (profileError) throw profileError;
      if (!existingProfile) {
        const { error } = await supabase.rpc("handle_new_user");
        if (error) throw error;
      }

      let avatarUrl: string | null = null;
      if (formState.avatarUri) {
        try {
          avatarUrl = await uploadImage(formState.avatarUri, "fotos", "perfiles");
        } catch (err) {
          log.warn("handleRegister: no se pudo subir la foto", err);
          if (isMediaUnavailable(err)) {
            Burnt.toast({
              title: `${MEDIA_UNAVAILABLE_MESSAGE} Podrás agregar tu foto desde tu perfil.`,
              preset: "error",
              duration: 5,
            });
          }
        }
      }

      const { data: profile, error: updateError } = await supabase
        .from("perfiles")
        .update({
          ...profileDetails,
          ...(avatarUrl ? { foto: avatarUrl } : {}),
        })
        .eq("id", userId)
        .select("*")
        .maybeSingle();
      if (updateError) throw updateError;
      if (profile?.id !== userId) throw new Error("No se encontró el perfil del registro.");

      let verifiedProfile = profile;
      try {
        if (await applyStoredAdvisorInvite(userId)) {
          const { data, error } = await supabase
            .from("perfiles")
            .select("*")
            .eq("id", userId)
            .maybeSingle();
          if (error) throw error;
          if (data?.id === userId) verifiedProfile = data;
        }
      } catch (e) {
        log.warn("handleRegister: no se pudo procesar la invitación", e);
      }

      const { data: finalAuth, error: finalSessionError } = await supabase.auth.getSession();
      if (finalSessionError) throw finalSessionError;
      if (finalAuth.session?.user.id !== userId) {
        throw new Error("La sesión del registro ya no está disponible.");
      }

      if (Platform.OS !== "web") {
        try {
          OneSignal.login(userId);
          OneSignal.User.addTag("email", email);
        } catch (e) {
          log.warn("handleRegister: no se pudo configurar OneSignal", e);
        }
      }

      finishEmailRegistration({ session: finalAuth.session, profile: verifiedProfile });
      pendingRegistration.current = null;
      registrationActive.current = false;
      AsyncStorage.removeItem(DRAFT_KEY).catch(() => {});
      borrarClaves();
      log.info("handleRegister: Registro completado exitosamente", { userId });
      return true;
    } catch (error: any) {
      log.error("handleRegister: Error completando el registro", error);
      if (registration) {
        setError("Tu cuenta ya se creó. No pudimos completar tu perfil. Vuelve a pulsar Finalizar registro para reintentar.");
      } else {
        const msg = error?.message || "";
        const duplicateEmail = error?.code === "user_already_exists" ||
          /already registered|already in use/i.test(msg);
        setError(duplicateEmail
          ? "Ya existe una cuenta registrada con este correo electrónico."
          : msg || "Ocurrió un error al registrarse");
      }
      return false;
    } finally {
      if (!registration && registrationActive.current) {
        finishEmailRegistration();
        registrationActive.current = false;
      }
      registrationBusy.current = false;
      setLoading(false);
    }
  }, [formState, validateStep1, validateProfessionalData, uploadImage, beginEmailRegistration, finishEmailRegistration]);

  const cancelRegistration = useCallback(async () => {
    if (registrationBusy.current) return false;
    const pending = pendingRegistration.current;
    if (!registrationActive.current || !pending) return true;

    registrationBusy.current = true;
    setLoading(true);
    try {
      const { data, error } = await supabase.auth.getSession();
      if (error) throw error;
      if (data.session?.user.email?.toLowerCase() === pending.email) {
        const { error: signOutError } = await supabase.auth.signOut({ scope: "local" });
        if (signOutError) throw signOutError;
      }
      finishEmailRegistration();
      registrationActive.current = false;
      return true;
    } catch (error) {
      log.warn("cancelRegistration: no se pudo cerrar la sesión del registro", error);
      setError("No pudimos cerrar el registro. Vuelve a intentarlo.");
      return false;
    } finally {
      registrationBusy.current = false;
      setLoading(false);
    }
  }, [finishEmailRegistration]);

  return {
    // Estado
    formState,
    fieldErrors,
    loading,
    step,
    mode,
    error,
    // Setters
    updateField,
    setStep,
    setMode,
    resetForm,
    restoreDraft,
    setFormState,
    // Validaciones
    validateField,
    validateStep1,
    validateProfessionalData,
    validateLogin,
    // Acciones
    handleLogin,
    handleRegister,
    cancelRegistration,
    setLoading,
    clearError,
  };
}
