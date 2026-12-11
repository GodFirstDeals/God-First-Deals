import { supabase } from "../../lib/supabase";

  type DraftProduct = {
    id: string;
    slug: string;
    sku: string | null;
    reference_url: string | null;
    status: string;
  };
  type Offer = {
    id: string;
    product_id: string;
    affiliate_url: string | null;
    affiliate_program_id: string;
    country_id: string;
    product_match_status: string;
    is_active: boolean;
  };
  type Program = { id: string; network: string };
  type Country = { id: string; code: string };
  type Translation = { product_id: string; name: string; locale: string };
  type VerificationResult = {
    status?: string;
    matches?: boolean;
    destinationUrl?: string;
    error?: string;
    reason?: string;
  };

  function requireElement<T extends HTMLElement>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) {
      throw new Error("The JForce intake panel is missing " + selector + ".");
    }
    return element;
  }

  const panel = requireElement<HTMLElement>("#jumia-link-intake");
  const list = requireElement<HTMLDivElement>("#jumia-intake-list");
  const message = requireElement<HTMLParagraphElement>("#jumia-intake-message");
  const candidateForm = requireElement<HTMLFormElement>("#jumia-candidate-form");
  const candidateResult = requireElement<HTMLParagraphElement>("#jumia-candidate-result");
  const candidateSubmit = candidateForm.querySelector<HTMLButtonElement>("button[type=submit]");
  let loading = false;
  let reloadRequested = false;

  function setMessage(text: string, isError = false) {
    message.textContent = text;
    message.style.color = isError ? "#a14f3d" : "#8b6725";
  }

  function addField(
    form: HTMLFormElement,
    labelText: string,
    name: string,
    value: string | null,
    type = "text",
    placeholder = "",
  ) {
    const wrapper = document.createElement("div");
    wrapper.className = "intake-field";
    const label = document.createElement("label");
    const input = document.createElement("input");
    const id = "jumia-" + name + "-" + (form.dataset.offerId || "new");
    label.htmlFor = id;
    label.textContent = labelText;
    input.id = id;
    input.name = name;
    input.type = type;
    input.value = value || "";
    input.placeholder = placeholder;
    input.required = true;
    input.autocomplete = "off";
    wrapper.append(label, input);
    form.append(wrapper);
  }

  function renderCards(
    products: DraftProduct[],
    translations: Translation[],
    offers: Offer[],
    programs: Program[],
    countries: Country[],
  ) {
    list.replaceChildren();
    const programById = new Map<string, Program>(
      programs.map((item) => [item.id, item] as const),
    );
    const countryById = new Map<string, Country>(
      countries.map((item) => [item.id, item] as const),
    );
    const translationByProduct = new Map<string, Translation>();
    for (const translation of translations) {
      if (!translationByProduct.has(translation.product_id)) {
        translationByProduct.set(translation.product_id, translation);
      }
    }

    const jumiaOffers = offers.filter((offer) => {
      const program = programById.get(offer.affiliate_program_id);
      return String(program?.network || "").toLowerCase() === "jumia" &&
        countryById.get(offer.country_id)?.code === "NG";
    });

    if (!jumiaOffers.length) {
      const empty = document.createElement("p");
      empty.className = "intake-empty";
      empty.textContent = "No active Nigerian Jumia draft offers are available for manual link intake.";
      list.append(empty);
      return;
    }

    const productById = new Map<string, DraftProduct>(
      products.map((item) => [item.id, item] as const),
    );
    for (const offer of jumiaOffers) {
      const product = productById.get(offer.product_id);
      if (!product) continue;
      const translation = translationByProduct.get(product.id);
      const card = document.createElement("article");
      card.className = "intake-card";
      const title = document.createElement("h3");
      title.textContent = translation?.name || product.slug;
      const meta = document.createElement("div");
      meta.className = "intake-meta";
      meta.textContent = "Draft product · " + product.slug + " · Link match: " + (offer.product_match_status || "unverified") + (offer.is_active ? "" : " · Offer inactive — not publishable yet");
      const form = document.createElement("form");
      form.className = "intake-form";
      form.dataset.offerId = offer.id;
      form.dataset.productId = product.id;
      addField(form, "Jumia SKU", "sku", product.sku, "text", "e.g. GE779EA800HI3NAFAMZ");
      addField(form, "Original Jumia product URL", "candidateUrl", product.reference_url, "url", "https://www.jumia.com.ng/...");
      addField(form, "JForce affiliate link", "affiliateUrl", offer.affiliate_url, "url", "https://jmia.io/...");
      const submit = document.createElement("button");
      submit.className = "intake-submit";
      submit.type = "submit";
      submit.textContent = "Verify & save";
      form.append(submit);
      const result = document.createElement("p");
      result.className = "intake-result";
      result.setAttribute("role", "status");
      result.setAttribute("aria-live", "polite");
      form.addEventListener("submit", (event) => submitIntake(event, form, result, submit));
      card.append(title, meta, form, result);
      list.append(card);
    }
  }

  async function loadOffers() {
    if (loading) {
      reloadRequested = true;
      return;
    }
    loading = true;
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !sessionData.session) {
        panel.hidden = true;
        setMessage("Sign in as a God First Deals administrator to manage JForce links.");
        list.replaceChildren();
        return;
      }
      const { data: isAdmin, error: adminError } = await supabase.rpc("is_admin");
      if (adminError || isAdmin !== true) {
        panel.hidden = true;
        setMessage("Administrator access is required.", true);
        list.replaceChildren();
        return;
      }
      panel.hidden = false;

      const { data: productData, error: productError } = await supabase.from("products")
        .select("id,slug,sku,reference_url,status")
        .eq("status", "draft")
        .eq("source_active", false)
        .order("created_at", { ascending: false });
      if (productError) throw new Error("Could not load draft products.");
      const products = (productData || []) as unknown as DraftProduct[];
      if (!products.length) {
        list.replaceChildren();
        setMessage("There are no draft products awaiting review.");
        return;
      }

      const productIds = products.map((item) => item.id);
      const { data: offerData, error: offerError } = await supabase.from("product_offers")
        .select("id,product_id,affiliate_url,affiliate_program_id,country_id,product_match_status,is_active")
        .in("product_id", productIds);
      if (offerError) throw new Error("Could not load product offers.");
      const offers = (offerData || []) as unknown as Offer[];

      const programIds = [...new Set(offers.map((item) => item.affiliate_program_id))];
      const countryIds = [...new Set(offers.map((item) => item.country_id))];
      const [translationResult, programResult, countryResult] = await Promise.all([
        supabase.from("product_translations").select("product_id,name,locale")
          .in("product_id", productIds),
        programIds.length
          ? supabase.from("affiliate_programs").select("id,network").in("id", programIds)
          : Promise.resolve({ data: [], error: null }),
        countryIds.length
          ? supabase.from("countries").select("id,code").in("id", countryIds)
          : Promise.resolve({ data: [], error: null }),
      ]);
      if (translationResult.error || programResult.error || countryResult.error) {
        throw new Error("Could not load product names or affiliate program details.");
      }

      const translations = (translationResult.data || []) as unknown as Translation[];
      const programs = (programResult.data || []) as unknown as Program[];
      const countries = (countryResult.data || []) as unknown as Country[];
      renderCards(products, translations, offers, programs, countries);
      setMessage("Paste each original product URL and its matching JForce link. A mismatch is logged and rejected.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not load JForce link intake.", true);
    } finally {
      loading = false;
      if (reloadRequested) {
        reloadRequested = false;
        void loadOffers();
      }
    }
  }

  candidateForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!candidateSubmit || candidateSubmit.disabled) return;
    candidateSubmit.disabled = true;
    candidateResult.className = "intake-result";
    candidateResult.textContent = "Checking the Jumia URL and creating a draft…";
    try {
      const formData = new FormData(candidateForm);
      const name = String(formData.get("name") || "").trim();
      const sku = String(formData.get("sku") || "").trim().toUpperCase();
      const candidateUrl = String(formData.get("candidateUrl") || "").trim();
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !sessionData.session) {
        throw new Error("Your administrator session has expired. Sign in again.");
      }
      const { data: isAdmin, error: adminError } = await supabase.rpc("is_admin");
      if (adminError || isAdmin !== true) throw new Error("Administrator access is required.");
      const { data, error } = await supabase.rpc("create_jumia_manual_candidate", {
        p_name: name,
        p_sku: sku,
        p_candidate_url: candidateUrl,
      });
      if (error) throw new Error(error.message || "The Jumia draft could not be created.");
      candidateForm.reset();
      candidateResult.className = "intake-result success";
      candidateResult.textContent = "Draft created. Product ID: " + String(data?.product_id || "").slice(0, 8) +
        ". Generate the matching affiliate link separately, then enter it below. The product is not published.";
      await loadOffers();
    } catch (error) {
      candidateResult.className = "intake-result error";
      candidateResult.textContent = error instanceof Error ? error.message : "Could not add the Jumia draft.";
    } finally {
      if (candidateSubmit) candidateSubmit.disabled = false;
    }
  });

  async function submitIntake(
    event: SubmitEvent,
    form: HTMLFormElement,
    result: HTMLParagraphElement,
    submit: HTMLButtonElement,
  ) {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    result.className = "intake-result";
    result.textContent = "Checking the destination and product identifier…";
    try {
      const formData = new FormData(form);
      const sku = String(formData.get("sku") || "").trim().toUpperCase();
      const candidateUrl = String(formData.get("candidateUrl") || "").trim();
      const affiliateUrl = String(formData.get("affiliateUrl") || "").trim();
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !sessionData.session) throw new Error("Your administrator session has expired. Sign in again.");

      const response = await fetch("/api/admin/jumia-link/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + sessionData.session.access_token,
        },
        body: JSON.stringify({ candidateUrl, affiliateUrl }),
      });
      const verification = await response.json() as VerificationResult;
      const status = verification.status === "matched_pending_tracking_verification"
        ? "matched"
        : verification.status === "rejected"
          ? "rejected"
          : "unverified";

      if (status === "unverified") {
        throw new Error(verification.error || "The destination could not be verified. Nothing was saved.");
      }

      const { data: intakeId, error: saveError } = await supabase.rpc("record_jumia_manual_link_intake", {
        p_offer_id: form.dataset.offerId || "",
        p_candidate_url: candidateUrl,
        p_sku: sku,
        p_affiliate_url: affiliateUrl,
        p_resolved_url: verification.destinationUrl || null,
        p_match_status: status,
        p_reason: verification.reason || (status === "matched" ? "Product identifier matched." : "Product identifier mismatch."),
      });
      if (saveError) throw new Error("Verification completed, but the audit record could not be saved: " + saveError.message);

      if (status === "matched") {
        result.className = "intake-result success";
        result.textContent = "Product matched and saved (record " + String(intakeId).slice(0, 8) + "). Affiliate tracking is still unverified; the product remains a draft.";
        await loadOffers();
      } else {
        result.className = "intake-result error";
        result.textContent = "Rejected: this JForce link resolves to a different Jumia product. The failed attempt was recorded; no product link was changed.";
      }
    } catch (error) {
      result.className = "intake-result error";
      result.textContent = error instanceof Error ? error.message : "Could not verify and save this link.";
    } finally {
      submit.disabled = false;
    }
  }

  supabase.auth.onAuthStateChange((event, session) => {
    if (session && event !== "SIGNED_OUT") queueMicrotask(() => void loadOffers());
    if (event === "SIGNED_OUT") {
      panel.hidden = true;
      list.replaceChildren();
      setMessage("Sign in as a God First Deals administrator to manage JForce links.");
    }
  });
  void loadOffers();