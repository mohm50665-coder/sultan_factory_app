import React, {
  forwardRef,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Text as NativeText,
  TextInput as NativeTextInput,
  View,
  Platform,
  StyleSheet,
  Alert as NativeAlert,
  type TextProps,
  type TextInputProps,
} from "react-native";
import {
  displayText,
  displayTranslationState,
  ensureDisplayTexts,
  getDisplayLanguage,
  getDisplayVersion,
  requestDisplayTexts,
  subscribeDisplay,
} from "../lib/i18n/display-store";

const arabic = /[\u0600-\u06ff]/;

export function useDisplayLanguage() {
  useSyncExternalStore(subscribeDisplay, getDisplayVersion, getDisplayVersion);
  return getDisplayLanguage();
}

function stringsIn(node: React.ReactNode, result: string[] = []): string[] {
  if (typeof node === "string") result.push(node);
  else if (Array.isArray(node))
    node.forEach((child) => stringsIn(child, result));
  else if (
    React.isValidElement<{ children?: React.ReactNode }>(node) &&
    node.type === React.Fragment
  )
    stringsIn(node.props.children, result);
  return result;
}

function translatedChildren(node: React.ReactNode): React.ReactNode {
  if (typeof node === "string") return displayText(node);
  if (Array.isArray(node)) return node.map(translatedChildren);
  if (
    React.isValidElement<{ children?: React.ReactNode }>(node) &&
    node.type === React.Fragment
  )
    return React.cloneElement(
      node,
      undefined,
      translatedChildren(node.props.children),
    );
  // Numbers, keys, refs, interactive children and their business props stay original.
  return node;
}

export const Text = forwardRef<NativeText, TextProps>(function LocalizedText(
  { children, accessibilityLabel, accessibilityHint, style, ...props },
  ref,
) {
  const language = useDisplayLanguage();
  const sources = stringsIn(children);
  const sourceKey = JSON.stringify([
    sources,
    accessibilityLabel,
    accessibilityHint,
  ]);
  useEffect(() => {
    if (language === "en")
      requestDisplayTexts([
        ...sources,
        ...(accessibilityLabel ? [accessibilityLabel] : []),
        ...(accessibilityHint ? [accessibilityHint] : []),
      ]);
  }, [language, sourceKey]);
  const flatStyle = StyleSheet.flatten(style) || {};
  const codeOnly =
    sources.length > 0 && sources.every((value) => !arabic.test(value));
  const direction = language === "en" || codeOnly ? "ltr" : "rtl";
  const alignment =
    flatStyle.textAlign === "center" || flatStyle.textAlign === "justify"
      ? flatStyle.textAlign
      : language === "en"
        ? "left"
        : "right";
  // Web children/attributes belong solely to the root presentation observer.
  const native = Platform.OS !== "web";
  return (
    <NativeText
      {...props}
      ref={ref}
      accessibilityLabel={
        native && accessibilityLabel
          ? displayText(accessibilityLabel)
          : accessibilityLabel
      }
      accessibilityHint={
        native && accessibilityHint
          ? displayText(accessibilityHint)
          : accessibilityHint
      }
      style={[style, { writingDirection: direction, textAlign: alignment }]}
    >
      {native ? translatedChildren(children) : children}
    </NativeText>
  );
});
// Preserve existing `useRef<Text>` and `useRef<TextInput>` type references.
export type Text = NativeText;
export type TextInput = NativeTextInput;

export type LocalizedTextInputProps = TextInputProps & {
  /** Opt in only for ordinary names/notes. Never opt in identifiers or credentials. */
  displayTranslation?: boolean;
};

/** Defense in depth even when a caller accidentally opts a protected input in. */
export function canPreviewInput(props: LocalizedTextInputProps): boolean {
  if (!props.displayTranslation || props.secureTextEntry) return false;
  if (
    props.keyboardType &&
    !["default", "ascii-capable"].includes(props.keyboardType)
  )
    return false;
  const metadata = [
    props.accessibilityLabel,
    props.placeholder,
    props.nativeID,
    props.testID,
    props.autoComplete,
    props.textContentType,
    props.inputMode,
    props.returnKeyType,
  ]
    .filter(Boolean)
    .join(" ");
  return !/password|username|user.?name|search|phone|tel|email|numeric|number|decimal|url|code|barcode|token|رقم|كود|باركود|بحث|هاتف|جوال|بريد|كلمة\s*(?:المرور|مرور)|اسم\s*المستخدم/i.test(
    metadata,
  );
}

export const TextInput = forwardRef<NativeTextInput, LocalizedTextInputProps>(
  function LocalizedTextInput(
    {
      displayTranslation,
      placeholder,
      accessibilityLabel,
      accessibilityHint,
      style,
      ...props
    },
    ref,
  ) {
    const language = useDisplayLanguage();
    const eligible =
      Platform.OS !== "web" &&
      canPreviewInput({
        ...props,
        displayTranslation,
        placeholder,
        accessibilityLabel,
      });
    const originalValue = typeof props.value === "string" ? props.value : "";
    const [settledValue, setSettledValue] = useState("");
    useEffect(() => {
      if (language === "en")
        requestDisplayTexts([
          ...(placeholder ? [placeholder] : []),
          ...(accessibilityLabel ? [accessibilityLabel] : []),
          ...(accessibilityHint ? [accessibilityHint] : []),
        ]);
    }, [language, placeholder, accessibilityLabel, accessibilityHint]);
    useEffect(() => {
      if (!eligible || language !== "en" || !arabic.test(originalValue)) {
        setSettledValue("");
        return;
      }
      // Do not send every keystroke or show a translation belonging to an older edit.
      const timer = setTimeout(() => {
        setSettledValue(originalValue);
        requestDisplayTexts([originalValue]);
      }, 450);
      return () => clearTimeout(timer);
    }, [eligible, language, originalValue]);
    // The central observer owns web input attributes and debounced previews.
    const webProps =
      Platform.OS === "web"
        ? {
            dataSet: {
              ...(props as any).dataSet,
              "skip-translation-preview": canPreviewInput({
                ...props,
                displayTranslation,
                placeholder,
                accessibilityLabel,
              })
                ? "false"
                : "true",
            },
          }
        : {};
    const flatStyle = StyleSheet.flatten(style) || {};
    const input = (
      <NativeTextInput
        {...props}
        {...webProps}
        ref={ref}
        // value, defaultValue, onChange and onChangeText pass through untouched.
        placeholder={
          Platform.OS !== "web" && placeholder
            ? displayText(placeholder)
            : placeholder
        }
        accessibilityLabel={
          Platform.OS !== "web" && accessibilityLabel
            ? displayText(accessibilityLabel)
            : accessibilityLabel
        }
        accessibilityHint={
          Platform.OS !== "web" && accessibilityHint
            ? displayText(accessibilityHint)
            : accessibilityHint
        }
        style={[
          style,
          {
            writingDirection: arabic.test(originalValue) ? "rtl" : "ltr",
            textAlign:
              flatStyle.textAlign === "center"
                ? "center"
                : language === "en"
                  ? "left"
                  : "right",
          },
        ]}
      />
    );
    if (!eligible) return input;
    const showPreview =
      language === "en" &&
      settledValue === originalValue &&
      arabic.test(settledValue);
    const translated = showPreview ? displayText(settledValue) : "";
    const state = showPreview ? displayTranslationState(settledValue) : "ready";
    const wrapperLayout = Object.fromEntries(
      Object.entries(flatStyle).filter(([key]) =>
        [
          "flex",
          "flexGrow",
          "flexShrink",
          "flexBasis",
          "width",
          "minWidth",
          "maxWidth",
          "alignSelf",
        ].includes(key),
      ),
    );
    return (
      <View style={[{ maxWidth: "100%" }, wrapperLayout]} {...webProps}>
        {input}
        {showPreview ? (
          <Text
            accessibilityLiveRegion="polite"
            testID="input-translation-preview"
            style={{
              fontSize: 12,
              lineHeight: 18,
              color: "#63746C",
              marginTop: 4,
            }}
          >
            {state === "ready"
              ? translated
              : state === "unavailable"
                ? "Translation unavailable — original text is unchanged"
                : "Translation pending — original text is unchanged"}
          </Text>
        ) : null}
      </View>
    );
  },
);

/** Native imperative dialogs share display-only localization without changing callbacks. */
export const Alert: typeof NativeAlert = {
  ...NativeAlert,
  // React Native implements static methods; object spread alone can omit prompt.
  prompt: NativeAlert.prompt,
  alert(title, message, buttons, options) {
    const sources = [
      title,
      ...(message ? [message] : []),
      ...(buttons || []).flatMap((button) =>
        button.text ? [button.text] : [],
      ),
    ];
    const show = () =>
      NativeAlert.alert(
        displayText(title),
        message ? displayText(message) : message,
        buttons?.map((button) => ({
          ...button,
          text: button.text ? displayText(button.text) : button.text,
        })),
        options,
      );
    if (
      Platform.OS !== "web" &&
      getDisplayLanguage() === "en" &&
      sources.some((source) => displayTranslationState(source) !== "ready")
    ) {
      // Fixed/cached alerts are immediate. Unknown server prose gets one bounded attempt.
      void ensureDisplayTexts(sources, 3000).then(show, show);
    } else show();
  },
};
