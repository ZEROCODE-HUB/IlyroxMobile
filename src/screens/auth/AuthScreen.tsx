/**
 * AuthScreen.tsx
 * Pantalla principal de autenticación (Login / Registro)
 * Refactorizada para modularidad y mejor UX con teclado
 */

import React, { useState, useCallback, useEffect, useRef } from "react";
import {
  View,
  Text,
  Pressable,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  Image,
  Keyboard,
  Platform,
  useWindowDimensions,
} from "react-native";
import { AppBottomSheet } from "@/design-system/components/AppBottomSheet";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { COLORS } from "@/constants/colors";
import { useStableSafeInsets } from "@/context/SafeInsetsContext";
import { Button } from "@/design-system/components";
import { router } from "expo-router";

// Hooks
import { useAuthForm } from "./hooks/useAuthForm";
import type { AuthFormState } from "./hooks/useAuthForm";
import { useExternalAuth, AuthProvider, ExternalAuthFormData } from "./hooks";

// Componentes
import {
  AuthProviderButtons,
  LoginForm,
  RegisterStepOne,
  RegisterStepTwo,
  ExternalAuthForm,
} from "./components";

type AuthMethod = "none" | "email" | "external";

function getMissingBasicFields(form: AuthFormState): string[] {
  const missing: string[] = [];
  if (!form.name) missing.push("Nombre");
  if (!form.lastNamePaterno) missing.push("Apellido paterno");
  if (!form.lastNameMaterno) missing.push("Apellido materno");
  if (!form.email) missing.push("Correo electrónico");
  if (!form.password) missing.push("Contraseña");
  if (!form.confirmPassword) missing.push("Confirmar contraseña");
  if (!form.estado) missing.push("Estado");
  return missing;
}

function getMissingProfessionalFields(form: AuthFormState): string[] {
  const missing: string[] = [];
  if (!form.avatarUri) missing.push("Foto de perfil");
  if (!form.ocupacion) missing.push("Ocupación");
  if (form.ocupacion === "Asesor Inmobiliario") {
    if (!form.modalidad) missing.push("Modalidad");
    if (form.modalidad === "Inmobiliaria" && !form.nombreInmobiliaria) {
      missing.push("Nombre de inmobiliaria");
    }
  }
  if (!form.fechaInicioCarrera) missing.push("Fecha de inicio de carrera");
  if (!form.biografia) missing.push("Biografía");
  if (!form.acceptedTerms) missing.push("Aceptar Términos y Condiciones");
  if (!form.acceptedPrivacy) missing.push("Aceptar la Política de Privacidad");
  if (!form.acceptedAge) missing.push("Confirmar que tienes 18 años o más");
  return missing;
}

export default function AuthScreen() {
  const [modalVisible, setModalVisible] = useState(false);
  const [authMethod, setAuthMethod] = useState<AuthMethod>("none");
  const [missingFields, setMissingFields] = useState<string[]>([]);

  // Estado para auth externa
  const [externalFormData, setExternalFormData] =
    useState<ExternalAuthFormData>({
      name: "",
      lastNamePaterno: "",
      lastNameMaterno: "",
      phone: "",
      estado: "",
      avatarUri: null,
      ocupacion: "",
      modalidad: "",
      nombreInmobiliaria: "",
      fechaInicioCarrera: "",
      acceptedTerms: false,
      acceptedPrivacy: false,
      acceptedAge: false,
      acceptedMarketing: false,
    });

  const { top, bottom } = useStableSafeInsets();
  const { height: screenHeight } = useWindowDimensions();

  // Altura real del teclado (0 si está cerrado). Con ella subimos el sheet justo
  // por encima del teclado y limitamos su alto al espacio disponible, así se
  // adapta al contenido: login queda compacto y registro hace scroll sin cortarse.
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  // Espejo por ref para no encoger el sheet mientras el teclado sigue abierto.
  const keyboardHeightRef = useRef(0);
  useEffect(() => {
    const showEvt =
      Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvt =
      Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const showSub = Keyboard.addListener(showEvt, (e) => {
      const h = e.endCoordinates?.height ?? 0;
      // Solo crecer, nunca encoger con el teclado abierto: en Android
      // `keyboardDidShow` se re-emite con altura distinta al aparecer/ocultar la
      // barra de sugerencias del teclado, y eso hacía saltar el sheet en cada
      // tecla ("parpadea de posición"). Con Math.max el layout queda estable.
      if (h > keyboardHeightRef.current) {
        keyboardHeightRef.current = h;
        setKeyboardHeight(h);
      }
    });
    const hideSub = Keyboard.addListener(hideEvt, () => {
      keyboardHeightRef.current = 0;
      setKeyboardHeight(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // Hooks de autenticación
  const authForm = useAuthForm();
  const externalAuth = useExternalAuth();

  // REV13-07: si la app se cerro o reinicio mientras se llenaba el registro (p. ej. al ir a la camara), al volver se
  // reabre el formulario con lo que ya estaba escrito (sin contrasenas).
  useEffect(() => {
    let vivo = true;
    authForm.restoreDraft().then((hay) => {
      if (vivo && hay) {
        setAuthMethod("none");
        setModalVisible(true);
      }
    });
    return () => {
      vivo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Abrir modal
  const handleOpenModal = useCallback(
    (mode: "login" | "register") => {
      authForm.setMode(mode);
      authForm.setStep(1);
      authForm.resetForm();
      setMissingFields([]);
      setAuthMethod("none");
      setModalVisible(true);
      if (mode === "register") void authForm.restoreDraft();
    },
    [authForm],
  );

  const dismissModal = useCallback(() => {
    setMissingFields([]);
    setModalVisible(false);
    setAuthMethod("none");
    authForm.resetForm();
  }, [authForm]);

  const handleCloseModal = useCallback(async () => {
    if (authForm.mode === "register" && authMethod === "email") {
      if (!(await authForm.cancelRegistration())) return;
    }
    dismissModal();
  }, [authForm, authMethod, dismissModal]);

  // Manejar auth con proveedor externo
  const handleProviderAuth = useCallback(
    async (provider: AuthProvider) => {
      await externalAuth.handleProviderAuth(
        provider,
        // Callback cuando necesita completar perfil
        (user, extractedData) => {
          setExternalFormData({
            name: extractedData.name || "",
            lastNamePaterno: extractedData.lastNamePaterno || "",
            lastNameMaterno: "",
            phone: "",
            estado: "",
            avatarUri: null,
            ocupacion: "",
            modalidad: "",
            nombreInmobiliaria: "",
            fechaInicioCarrera: "",
            acceptedTerms: false,
            acceptedPrivacy: false,
            acceptedAge: false,
            acceptedMarketing: false,
          });
          setAuthMethod("external");
        },
        // Callback cuando login exitoso
        () => {
          handleCloseModal();
        },
      );
    },
    [externalAuth, handleCloseModal],
  );

  // Actualizar campo de formulario externo
  const updateExternalField = useCallback(
    <K extends keyof ExternalAuthFormData>(
      field: K,
      value: ExternalAuthFormData[K],
    ) => {
      setExternalFormData((prev) => ({ ...prev, [field]: value }));
    },
    [],
  );

  // Finalizar registro externo
  const handleFinalizeExternal = useCallback(async () => {
    await externalAuth.finalizeExternalRegistration(
      externalFormData,
      handleCloseModal,
    );
  }, [externalAuth, externalFormData, handleCloseModal]);

  // Cancelar registro externo
  const handleCancelExternal = useCallback(async () => {
    await externalAuth.cancelExternalRegistration();
    setAuthMethod("none");
  }, [externalAuth]);

  // Manejar login con email
  const handleLogin = useCallback(async () => {
    const success = await authForm.handleLogin();
    if (success) {
      handleCloseModal();
    }
  }, [authForm, handleCloseModal]);

  // Manejar registro con email
  const handleRegister = useCallback(async () => {
    Keyboard.dismiss();
    setMissingFields([
      ...getMissingBasicFields(authForm.formState),
      ...getMissingProfessionalFields(authForm.formState),
    ]);
    const success = await authForm.handleRegister();
    if (success) {
      dismissModal();
    }
  }, [authForm, dismissModal]);

  // Validar y avanzar al paso 2
  const handleNextStep = useCallback(() => {
    Keyboard.dismiss();
    const missing = getMissingBasicFields(authForm.formState);
    if (missing.length > 0) {
      setMissingFields(missing);
      authForm.validateStep1();
      return;
    }
    if (authForm.validateStep1()) {
      setMissingFields([]);
      authForm.setStep(2);
    }
  }, [authForm]);

  const dismissMissingFields = useCallback(() => {
    setMissingFields([]);
  }, []);

  // "Olvidé mi contraseña": en iOS un Modal nativo presentado tapa la navegación,
  // así que cerramos primero el bottom sheet y luego navegamos.
  const handleForgotPassword = useCallback(() => {
    setModalVisible(false);
    setAuthMethod("none");
    authForm.resetForm();
    const go = () => router.push("/forgot-password");
    if (Platform.OS === "ios") {
      setTimeout(go, 350);
    } else {
      go();
    }
  }, [authForm]);

  // Renderizar contenido del modal según el estado
  const renderModalContent = () => {
    // Auth externa - completar perfil
    if (authMethod === "external" && externalAuth.pendingUser) {
      return (
        <ExternalAuthForm
          pendingUser={externalAuth.pendingUser}
          formData={externalFormData}
          loading={externalAuth.loading}
          onUpdateField={updateExternalField}
          onSubmit={handleFinalizeExternal}
          onCancel={handleCancelExternal}
        />
      );
    }

    // Selección de método
    if (authMethod === "none") {
      return (
        <AuthProviderButtons
          onProviderPress={handleProviderAuth}
          onEmailPress={() => {
            authForm.clearError();
            setAuthMethod("email");
          }}
          loading={externalAuth.loading}
        />
      );
    }

    // Auth con email
    if (authMethod === "email") {
      if (authForm.mode === "login") {
        return (
          <LoginForm
            formState={authForm.formState}
            loading={authForm.loading}
            onUpdateField={authForm.updateField}
            onSubmit={handleLogin}
            onBack={() => {
              authForm.clearError();
              setAuthMethod("none");
            }}
            onForgotPassword={handleForgotPassword}
          />
        );
      }

      // Registro - Paso 1
      if (authForm.step === 1) {
        return (
          <RegisterStepOne
            formState={authForm.formState}
            fieldErrors={authForm.fieldErrors}
            onUpdateField={authForm.updateField}
            onValidateField={authForm.validateField}
            onNext={handleNextStep}
            onBack={async () => {
              if (!(await authForm.cancelRegistration())) return;
              authForm.clearError();
              setAuthMethod("none");
            }}
          />
        );
      }

      // Registro - Paso 2
      return (
        <RegisterStepTwo
          formState={authForm.formState}
          loading={authForm.loading}
          onUpdateField={authForm.updateField}
          onSubmit={handleRegister}
          onBack={() => {
            if (!authForm.loading) authForm.setStep(1);
          }}
        />
      );
    }

    return null;
  };

  // Título del modal según el estado
  const getModalTitle = () => {
    if (externalAuth.pendingUser) return "Completa tu perfil";
    return authForm.mode === "login" ? "Bienvenido de nuevo" : "Crear cuenta";
  };

  return (
    <View style={styles.container}>
      {/* Background */}
      <Image
        source={require("../../assets/ImgFondo.jpg")}
        style={styles.backgroundImage}
        resizeMode="cover"
      />

      <LinearGradient
        colors={["transparent", "rgba(0,0,0,2)"]}
        style={styles.gradient}
      />

      <View style={styles.content}>
        {/* Logo */}
        <View style={styles.header}>
          <View style={styles.logoWrapper}>
            <Image
              source={require("../../assets/Logo.png")}
              style={styles.logo}
              resizeMode="contain"
            />
          </View>
        </View>

        {/* Botones principales */}
        <View style={styles.buttonsContainer}>
          <Button
            label="Iniciar Sesión"
            onPress={() => handleOpenModal("login")}
            variant="primary"
            size="lg"
            fullWidth
            style={styles.loginButton}
            labelStyle={styles.loginButtonText}
          />

          <Button
            label="Registrarme"
            onPress={() => handleOpenModal("register")}
            variant="outline"
            size="lg"
            fullWidth
            style={styles.registerButton}
            labelStyle={styles.registerButtonText}
          />
        </View>
      </View>

      {/* Modal de autenticación */}
      <AppBottomSheet visible={modalVisible} onClose={handleCloseModal}>
        <View
          style={[
            styles.modalContent,
            keyboardHeight > 0
              ? {
                  // Sube el sheet justo por encima del teclado y limita su alto
                  // al espacio disponible; el contenido scrollea si hace falta.
                  marginBottom: keyboardHeight,
                  maxHeight: screenHeight - keyboardHeight - top - 12,
                  paddingBottom: 16,
                }
              : {
                  minHeight: "40%",
                  maxHeight: "90%",
                  paddingBottom: Math.max(30, bottom),
                },
          ]}
        >
          {/* Header del modal */}
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{getModalTitle()}</Text>
            <TouchableOpacity onPress={handleCloseModal} activeOpacity={0.7}>
              <Ionicons name="close" size={24} color={COLORS.textSecondary} />
            </TouchableOpacity>
          </View>

          {/* Banner de error inline (visible dentro del sheet en iOS y Android) */}
          {authForm.error ? (
            <View style={styles.errorBanner}>
              <Ionicons name="alert-circle" size={18} color={COLORS.errorDark} />
              <Text style={styles.errorText}>{authForm.error}</Text>
            </View>
          ) : null}

          {/* Contenido del modal */}
          {renderModalContent()}
        </View>
        {missingFields.length > 0 && (
          <View style={styles.missingFieldsOverlay}>
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={dismissMissingFields}
              accessibilityRole="button"
              accessibilityLabel="Cerrar campos pendientes"
            />
            <View style={styles.missingFieldsDialog}>
              <View style={styles.missingFieldsIcon}>
                <Ionicons
                  name="alert-circle"
                  size={32}
                  color={COLORS.errorDark}
                />
              </View>
              <Text style={styles.missingFieldsTitle}>Campos pendientes</Text>
              <Text style={styles.missingFieldsDescription}>
                Completa estos campos para continuar con tu registro:
              </Text>
              <ScrollView
                style={styles.missingFieldsList}
                showsVerticalScrollIndicator={false}
              >
                {missingFields.map((field) => (
                  <View key={field} style={styles.missingFieldsRow}>
                    <Ionicons
                      name="ellipse"
                      size={8}
                      color={COLORS.errorDark}
                      style={styles.missingFieldsBullet}
                    />
                    <Text style={styles.missingFieldsItem}>{field}</Text>
                  </View>
                ))}
              </ScrollView>
              <Button
                label="Entendido"
                onPress={dismissMissingFields}
                variant="primary"
                size="lg"
                fullWidth
              />
            </View>
          </View>
        )}
      </AppBottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: "center",
    padding: 20,
    position: "relative",
    overflow: "hidden",
  },
  backgroundImage: {
    position: "absolute",
    height: "100%",
    top: 0,
    left: 0,
  },
  gradient: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: "50%",
  },
  content: {
    flex: 1,
    justifyContent: "space-between",
    paddingVertical: 60,
  },
  header: {
    alignItems: "center",
    justifyContent: "center",
    marginTop: 60,
    width: "100%",
  },
  logoWrapper: {
    backgroundColor: "transparent",
  },
  logo: {
    width: 240,
    height: 96,
  },
  buttonsContainer: {
    gap: 16,
    width: "100%",
  },
  loginButton: {
    height: 56,
    borderRadius: 12,
    shadowColor: COLORS.primary,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 5,
  },
  loginButtonText: {
    fontSize: 18,
    fontWeight: "bold",
  },
  registerButton: {
    height: 56,
    borderRadius: 12,
    borderWidth: 2,
  },
  registerButtonText: {
    fontSize: 18,
    fontWeight: "bold",
  },
  modalContent: {
    backgroundColor: COLORS.white,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 24,
    width: "100%",
  },
  missingFieldsOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 100,
    elevation: 20,
    backgroundColor: "rgba(15, 23, 42, 0.52)",
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  missingFieldsDialog: {
    width: "100%",
    maxWidth: 380,
    maxHeight: "85%",
    backgroundColor: COLORS.white,
    borderRadius: 20,
    padding: 24,
  },
  missingFieldsIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: COLORS.errorLight,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
    marginBottom: 12,
  },
  missingFieldsTitle: {
    fontSize: 20,
    fontWeight: "bold",
    color: COLORS.textPrimary,
    textAlign: "center",
    marginBottom: 8,
  },
  missingFieldsDescription: {
    fontSize: 14,
    lineHeight: 20,
    color: COLORS.textSecondary,
    textAlign: "center",
    marginBottom: 16,
  },
  missingFieldsList: {
    flexGrow: 0,
    maxHeight: 300,
    marginBottom: 20,
  },
  missingFieldsRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    marginBottom: 10,
  },
  missingFieldsBullet: {
    marginTop: 6,
  },
  missingFieldsItem: {
    flex: 1,
    color: COLORS.textPrimary,
    fontSize: 15,
    lineHeight: 21,
  },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: COLORS.errorLight,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginBottom: 16,
  },
  errorText: {
    flex: 1,
    color: COLORS.errorDark,
    fontSize: 14,
    fontWeight: "500",
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 24,
  },
  modalTitle: {
    fontSize: 20,
    fontWeight: "bold",
    color: COLORS.textPrimary,
    flex: 1,
    marginRight: 12,
  },
});
