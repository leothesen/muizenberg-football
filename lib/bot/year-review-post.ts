import type { YearReview } from "@/domain/year-review";
import { YEAR_IMAGE_SIZE, yearReviewImages } from "@/lib/og/year-review-image";
import type { TelegramClient } from "@/lib/telegram/client";
import type { IllustrateDeps } from "./illustrate";
import { yearCaption } from "./year-review";

/**
 * Send the end-of-year album, or just its words if the pictures cannot be drawn or sent.
 *
 * Shared by the real post and by /rehearse, so that a rehearsal tests the thing itself.
 * Hands back what went wrong with the pictures, or null when they went out.
 */
export async function sendYearAlbum(
  deps: { client: TelegramClient; render: IllustrateDeps["render"] },
  chatId: number,
  review: YearReview,
): Promise<unknown> {
  const caption = yearCaption(review);

  try {
    const photos: Uint8Array[] = [];
    for (const element of yearReviewImages(review)) {
      photos.push(await deps.render(element, YEAR_IMAGE_SIZE));
    }
    await deps.client.sendMediaGroup({ chat_id: chatId, photos, caption });
    return null;
  } catch (error) {
    console.error("[year review] album failed, sending text", error);
    await deps.client.sendMessage({ chat_id: chatId, text: caption, parse_mode: "HTML" });
    return error ?? new Error("unknown");
  }
}
