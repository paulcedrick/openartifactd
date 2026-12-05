import { createFileRoute } from "@tanstack/react-router";
import Login from "@/pages/login";
import { loginData } from "@/server/data";
import { loginSearch } from "@/lib/search";
import { title } from "@/lib/title";

export const Route = createFileRoute("/login")({
  validateSearch: loginSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => loginData({ data: deps }),
  head: ({ loaderData }) => title(loaderData, "Sign in"),
  component: () => <Login {...Route.useLoaderData()} />,
});
