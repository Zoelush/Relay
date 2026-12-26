"use client";
import { browserOnly } from "@/components/relay/browser-only";
import OAuthConsent from "../../../agent/oauth-consent";
export default browserOnly(OAuthConsent);
