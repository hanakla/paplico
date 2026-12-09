import { isAuthApiError } from "@supabase/supabase-js";
import { createServiceClient } from "@/infra/supabase/server";
import { apiHandler } from "@/utils/nextjs";

/**
 * Ends the session the bearer access token belongs to, so its refresh token
 * stops working. Other sessions of the same user stay signed in.
 */
export const { POST, dynamic } = apiHandler({}, async (request) => {
	const authHeader = request.headers.get("authorization");
	if (!authHeader?.startsWith("Bearer ")) {
		return Response.json({ error: "Unauthorized" }, { status: 401 });
	}

	const { error } = await createServiceClient().auth.admin.signOut(
		authHeader.slice(7),
		"local",
	);

	if (error) {
		return Response.json(
			{ error: error.message },
			{ status: isAuthApiError(error) ? 401 : 502 },
		);
	}

	return Response.json({ success: true });
});
