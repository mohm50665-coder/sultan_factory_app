import React from "react";
import { useRouter } from "expo-router";
import { Page, Card, Notice, Button } from "@/components/operations-ui";

export default function ForgotPasswordScreen() {
  const router = useRouter();
  return <Page title="استعادة الدخول" subtitle="الأهداف وإجراءات التنفيذ والمراقبة" onBack={() => router.replace("/login")}>
    <Card title="تواصل مع مدير النظام">
      <Notice text="كلمات مرور الحسابات الحالية لم تتغير. إذا نسيت كلمة مرورك، يتولى الأدمن التحقق من هويتك وإعادة تعيينها بأمان. لا يكفي اسم المستخدم ورقم الجوال لإثبات ملكية الحساب." />
      <Button title="العودة إلى تسجيل الدخول" onPress={() => router.replace("/login")} />
    </Card>
  </Page>;
}
