from django.urls import path
from django.http import JsonResponse
from .views import index, benchmark

urlpatterns = [path("", index), path("api/", index), path("health/", lambda request: JsonResponse({"status": "ok"})),
               path("benchmark/<str:database>/", benchmark)]
