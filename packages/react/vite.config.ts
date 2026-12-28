import tailwindcss from "@tailwindcss/vite";
import { visualServer } from "ui-visual/vite";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [tailwindcss(), visualServer()] });
