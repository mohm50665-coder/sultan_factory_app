import React, { useState } from "react";
import { View, TouchableOpacity, ScrollView, ActivityIndicator, StyleSheet, KeyboardAvoidingView, Platform } from "react-native";
import { Text, TextInput, Alert } from "@/components/localized-text";
import { useRouter } from "expo-router";
import { ScreenContainer } from "@/components/screen-container";
import { useColors } from "@/hooks/use-colors";
import { useAuth } from "@/lib/auth-context";
import { useLanguage } from "@/lib/language-context";
import { MaterialIcons } from "@expo/vector-icons";

export default function LoginScreen() {
  const router = useRouter();
  const colors = useColors();
  const { login, logout } = useAuth();
  const { t, language, toggleLanguage, isRtl } = useLanguage();
  const isAr = language === "ar";
  const [isLoading, setIsLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [formData, setFormData] = useState({
    username: "",
    password: "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});

  const validateForm = () => {
    const newErrors: Record<string, string> = {};
    if (!formData.username.trim()) {
      newErrors.username = isAr ? "اسم المستخدم مطلوب" : "Username is required";
    }
    if (!formData.password) {
      newErrors.password = isAr ? "كلمة المرور مطلوبة" : "Password is required";
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleLogin = async () => {
    if (!validateForm()) return;
    setIsLoading(true);
    setSubmitError(null);
    try {
      await login(formData.username, formData.password);
      router.replace("/(tabs)");
    } catch (error) {
      const message = error instanceof Error ? error.message : t("login_failed");
      setSubmitError(message);
      if (Platform.OS !== "web") {
        Alert.alert(t("error"), message);
      }
    } finally {
      setIsLoading(false);
    }
  };


  const handleFreshLogin = async () => {
    await logout();
    setSubmitError(null);
    setErrors({});
    setFormData({ username: "", password: "" });
  };

  const textAlign = isRtl ? "right" : "left";

  return (
    <ScreenContainer containerClassName="bg-background">
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={{ flex: 1 }}
      >
        <ScrollView contentContainerStyle={{ flexGrow: 1 }}>
          {/* Language Toggle */}
          <View style={styles.langRow}>
            <TouchableOpacity onPress={toggleLanguage} style={styles.langBtn}>
              <MaterialIcons name="language" size={18} color="white" />
              <Text style={styles.langBtnText}>
                {isAr ? "English" : "العربية"}
              </Text>
            </TouchableOpacity>
          </View>

          <View style={styles.mainContainer}>
            {/* Logo Section */}
            <View style={styles.logoSection}>
              <View style={styles.logoCircle}>
                <MaterialIcons name="factory" size={44} color="#123D32" />
              </View>
              <Text style={styles.logoTitle}>{t("app_name")}</Text>
              <Text style={styles.logoSubtitle}>{isAr ? "مصنع السلطان للجوارب · الدخول بالحسابات الحالية" : "Sultan Factory · Sign in with your existing account"}</Text>
            </View>

            {/* Form Card */}
            <View style={styles.formCard}>
              {/* Username */}
              <View style={styles.inputGroup}>
                <Text style={[styles.label, { textAlign }]}>{t("username")}</Text>
                <View style={[styles.inputContainer, errors.username ? styles.inputError : null]}>
                  <TextInput
                    style={[styles.input, { textAlign }]}
                    placeholder={t("enter_username")}
                    placeholderTextColor="#9ca3af"
                    value={formData.username}
                    onChangeText={(text) => {
                      setFormData({ ...formData, username: text });
                      if (errors.username) setErrors({ ...errors, username: "" });
                    }}
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!isLoading}
                    returnKeyType="next"
                  />
                  <MaterialIcons name="person-outline" size={20} color="#9ca3af" />
                </View>
                {errors.username && (
                  <Text style={[styles.errorText, { textAlign }]}>{errors.username}</Text>
                )}
              </View>

              {/* Password */}
              <View style={styles.inputGroup}>
                <Text style={[styles.label, { textAlign }]}>{t("password")}</Text>
                <View style={[styles.inputContainer, errors.password ? styles.inputError : null]}>
                  <TouchableOpacity onPress={() => setShowPassword(!showPassword)}>
                    <MaterialIcons
                      name={showPassword ? "visibility" : "visibility-off"}
                      size={20}
                      color="#9ca3af"
                    />
                  </TouchableOpacity>
                  <TextInput
                    style={[styles.input, { textAlign }]}
                    placeholder={t("enter_password")}
                    placeholderTextColor="#9ca3af"
                    value={formData.password}
                    onChangeText={(text) => {
                      setFormData({ ...formData, password: text });
                      if (errors.password) setErrors({ ...errors, password: "" });
                    }}
                    secureTextEntry={!showPassword}
                    editable={!isLoading}
                    returnKeyType="done"
                    onSubmitEditing={handleLogin}
                  />
                  <MaterialIcons name="lock-outline" size={20} color="#9ca3af" />
                </View>
                {errors.password && (
                  <Text style={[styles.errorText, { textAlign }]}>{errors.password}</Text>
                )}
              </View>

              {submitError && (
                <>
                  <Text style={styles.submitError} accessibilityRole="alert">{submitError}</Text>
                  <TouchableOpacity onPress={handleFreshLogin} style={{ marginTop: 8 }}>
                    <Text style={{ color: colors.primary, textAlign: "center", fontWeight: "700" }}>{isAr ? "مسح الجلسة وإعادة المحاولة" : "Clear session and try again"}</Text>
                  </TouchableOpacity>
                </>
              )}

              {/* Login Button */}
              <TouchableOpacity
                onPress={handleLogin}
                disabled={isLoading}
                style={[styles.loginButton, isLoading && { opacity: 0.6 }]}
              >
                {isLoading ? (
                  <ActivityIndicator color="white" />
                ) : (
                  <Text style={styles.loginButtonText}>{t("login")}</Text>
                )}
              </TouchableOpacity>


              {/* Forgot Password */}
              <TouchableOpacity
                onPress={() => router.push("/forgot-password")}
                style={styles.forgotPassword}
              >
                <Text style={styles.forgotPasswordText}>{t("forgot_password")}</Text>
              </TouchableOpacity>

              {/* Divider */}
              <View style={styles.divider}>
                <View style={styles.dividerLine} />
                <Text style={styles.dividerText}>{isAr ? "أو" : "or"}</Text>
                <View style={styles.dividerLine} />
              </View>

              {/* Register Link */}
              <View style={styles.registerRow}>
                <Text style={styles.registerLabel}>{t("no_account")} </Text>
                <TouchableOpacity onPress={() => router.push("/register")}>
                  <Text style={styles.registerLink}>{t("register")}</Text>
                </TouchableOpacity>
              </View>
            </View>


          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  langRow: {
    position: "absolute",
    top: 12,
    left: 16,
    zIndex: 10,
  },
  langBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "rgba(255,255,255,0.2)",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.3)",
  },
  langBtnText: {
    color: "white",
    fontSize: 12,
    fontWeight: "600",
  },
  mainContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 64,
    backgroundColor: "#123D32",
  },
  logoSection: {
    alignItems: "center",
    marginBottom: 20,
    width: "100%",
    maxWidth: 540,
  },
  logoCircle: {
    width: 88,
    height: 88,
    borderRadius: 44,
    backgroundColor: "rgba(255,255,255,0.95)",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 6,
  },
  logoTitle: {
    fontSize: 25,
    fontWeight: "bold",
    color: "white",
    marginBottom: 6,
    textAlign: "center",
  },
  logoSubtitle: {
    fontSize: 14,
    color: "rgba(255,255,255,0.8)",
  },
  formCard: {
    width: "100%",
    maxWidth: 480,
    backgroundColor: "white",
    borderRadius: 14,
    padding: 20,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.12,
    shadowRadius: 12,
    elevation: 6,
  },
  inputGroup: {
    marginBottom: 18,
  },
  label: {
    fontSize: 14,
    fontWeight: "600",
    color: "#1f2937",
    marginBottom: 8,
  },
  inputContainer: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1.5,
    borderColor: "#e5e7eb",
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 13,
    backgroundColor: "#f9fafb",
  },
  inputError: {
    borderColor: "#ef4444",
    backgroundColor: "#fef2f2",
  },
  input: {
    flex: 1,
    fontSize: 15,
    color: "#1f2937",
    marginHorizontal: 8,
  },
  errorText: {
    color: "#ef4444",
    fontSize: 12,
    marginTop: 4,
  },
  submitError: {
    color: "#b91c1c",
    backgroundColor: "#fef2f2",
    borderColor: "#fecaca",
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 12,
    textAlign: "right",
    fontSize: 13,
    lineHeight: 20,
  },
  loginButton: {
    backgroundColor: "#123D32",
    borderRadius: 12,
    paddingVertical: 15,
    marginTop: 4,
    marginBottom: 12,
    shadowColor: "#123D32",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.3,
    shadowRadius: 6,
    elevation: 4,
  },
  loginButtonText: {
    color: "white",
    fontWeight: "700",
    fontSize: 16,
    textAlign: "center",
  },

  forgotPassword: {
    marginBottom: 16,
  },
  forgotPasswordText: {
    color: "#123D32",
    fontWeight: "600",
    fontSize: 13,
    textAlign: "center",
  },
  divider: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 16,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: "#e5e7eb",
  },
  dividerText: {
    color: "#9ca3af",
    fontSize: 12,
    marginHorizontal: 12,
  },
  registerRow: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
  },
  registerLabel: {
    color: "#6b7280",
    fontSize: 13,
  },
  registerLink: {
    color: "#123D32",
    fontWeight: "700",
    fontSize: 13,
  },

});
