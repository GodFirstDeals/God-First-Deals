begin;

revoke all privileges on table
  public.product_source_evidence,
  public.offer_country_evidence,
  public.product_image_evidence,
  public.product_description_evidence
from public, anon, authenticated;

grant select, insert on table
  public.product_source_evidence,
  public.offer_country_evidence,
  public.product_image_evidence,
  public.product_description_evidence
to authenticated;

commit;
