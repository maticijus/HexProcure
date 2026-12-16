import { redirect } from "next/navigation";

// Signed-out visitors never reach this page: proxy sends them to /login.
export default function Home() {
  redirect("/dashboard");
}
