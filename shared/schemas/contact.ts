/**
 * The site's contact form: `POST /api/contact`. `website` is a field people
 * never see; a form that arrives with it filled in came from a bot.
 */

import { z } from "zod";
import { contactLimits } from "../limits";
import { chars, emailSchema } from "./common";

export const contactMessageSchema = z.object({
  name: chars(contactLimits.name),
  email: emailSchema,
  subject: chars(contactLimits.subject),
  message: chars(contactLimits.message),
  website: z.string().max(200).optional(),
});
export type ContactMessageInput = z.output<typeof contactMessageSchema>;
