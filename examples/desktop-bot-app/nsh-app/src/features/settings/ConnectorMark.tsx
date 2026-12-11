import { Image, Text, View } from "nsh";
import driveMark from "../../../assets/connectors/google-drive.svg";
import type { BotConnectorView } from "../../../../src/bridge/domains/bot.ts";
import { cn } from "../../ui/index.ts";

/** A connector's mark in a square tile: the one picture of it in Settings › Connections and in a Bot's Tools. */
export function ConnectorMark(props: { connector: BotConnectorView["id"]; size?: "sm" | "default" }) {
  const small = () => props.size !== "default";
  return (
    <View accessibilityElementsHidden class={cn("items-center justify-center rounded-lg", small() ? "size-8" : "size-10",
      props.connector === "cloudflare" ? "bg-primary" : "border border-border bg-card")}>
      {props.connector === "cloudflare"
        ? <Text class={cn("font-semibold text-primary-foreground", small() ? "text-xs" : "text-sm")}>CF</Text>
        : <Image src={driveMark} accessibilityElementsHidden class={small() ? "w-4 h-[14px]" : "w-5 h-[18px]"} />}
    </View>
  );
}
